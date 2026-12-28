"""End-to-end tests for Public Institution & Initial Primary College Administrator Onboarding."""

from __future__ import annotations

import io
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.database import SessionLocal, set_rls_context
from app.core.security import hash_password
from app.main import app
from app.models.stage1 import (
    AuditLog,
    College,
    CollegeAdminAppointment,
    CollegeDomain,
    CollegeVerificationPolicy,
    FacultyProfile,
    InstitutionApplication,
    InstitutionOnboardingDocument,
    Notification,
    User,
)

client = TestClient(app)


def _make_founder_token() -> tuple[str, uuid.UUID]:
    email = f"founder-{uuid.uuid4().hex[:8]}@campusline.app"
    pw = "FounderStrongPass!234"
    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        u = User(
            college_id=None,
            email=email,
            password_hash=hash_password(pw),
            role="founder",
            status="active",
            name="Test Founder",
            email_verified_at=None,
        )
        db.add(u)
        db.commit()
        fid = u.id
    finally:
        db.close()

    resp = client.post("/api/v1/auth/login", json={"email": email, "password": pw, "device_label": "pytest"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"], fid


def _valid_app_payload(slug: str, domain: str, email: str, emp_id: str = "EMP001") -> dict:
    return {
        "institution_name": f"Test Institute {slug}",
        "college_slug": slug,
        "city": "Chennai",
        "state_region": "Tamil Nadu",
        "country": "India",
        "timezone": "Asia/Kolkata",
        "website_url": f"https://{domain}",
        "official_domains": [{"domain": domain, "allowed_role": "both"}],
        "student_email_format": f"nameYYNNNNNN@{domain}",
        "faculty_email_format": f"first.last@{domain}",
        "student_reg_regex": r"^\d{10}$",
        "student_id_prefix": "25",
        "faculty_emp_regex": r"^EMP\d{3}$",
        "faculty_id_prefix": "EMP",
        "departments": ["CSE", "ECE"],
        "designations": ["Dean", "HoD", "Professor"],
        "applicant_title": "Dr.",
        "applicant_name": "Initial Admin",
        "applicant_email": email,
        "applicant_password": "AdminStrongPassword!123",
        "applicant_employee_id": emp_id,
        "applicant_department": "Administration",
        "applicant_designation": "Dean",
        "applicant_phone": "+91-9000000001",
        "applicant_note": "Authorized institutional onboarding request.",
    }


def _tiny_pdf() -> bytes:
    return b"%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n"


def test_public_onboarding_new_institution_end_to_end(tmp_path, monkeypatch):
    from app.core.config import get_settings

    settings = get_settings()
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path / "enc"))
    monkeypatch.setattr(settings, "mail_outbox_dir", str(tmp_path / "mail"))
    founder_tok, founder_id = _make_founder_token()
    founder_headers = {"Authorization": f"Bearer {founder_tok}"}

    uniq = uuid.uuid4().hex[:8]
    slug = f"newinst-{uniq}"
    domain = f"newinst-{uniq}.edu.in"
    admin_email = f"dean@{domain}"

    # 1. Applicant cannot specify a mismatched domain or student-only domain
    bad = _valid_app_payload(slug, domain, f"dean@other-{uniq}.edu.in")
    assert client.post("/api/v1/institutions/applications", json=bad).status_code == 422

    bad_role = _valid_app_payload(slug, domain, admin_email)
    bad_role["official_domains"] = [{"domain": domain, "allowed_role": "student"}]
    assert client.post("/api/v1/institutions/applications", json=bad_role).status_code == 422

    # 2. Submit valid public application
    sub = client.post("/api/v1/institutions/applications", json=_valid_app_payload(slug, domain, admin_email))
    assert sub.status_code == 201, sub.text
    sub_data = sub.json()
    app_id = sub_data["id"]
    status_token = sub_data["status_token"]
    assert sub_data["status"] == "pending"
    assert sub_data["existing_college_matched"] is False

    # 3. Pending application grants NO login, NO user, NO domain activation, NO appointment
    login_pending = client.post(
        "/api/v1/auth/login",
        json={"email": admin_email, "password": "AdminStrongPassword!123", "device_label": "test"},
    )
    assert login_pending.status_code == 401

    public_reg = client.post(
        "/api/v1/auth/register/student",
        json={
            "name": "Early Student",
            "email": f"s1@{domain}",
            "password": "StudentPassword!123",
            "reg_number": "2500000001",
            "batch": "2025-2029",
            "grad_year": 2029,
            "stream": "CSE",
        },
    )
    assert public_reg.status_code == 403

    # 4. Duplicate pending slug or overlapping domain is rejected (409)
    dup_slug = client.post("/api/v1/institutions/applications", json=_valid_app_payload(slug, f"alt-{uniq}.edu.in", f"x@alt-{uniq}.edu.in"))
    assert dup_slug.status_code == 409

    dup_dom = client.post("/api/v1/institutions/applications", json=_valid_app_payload(f"other-{uniq}", domain, f"other@{domain}"))
    assert dup_dom.status_code == 409

    # 5. Supporting document upload requires valid status token & real magic bytes
    bad_tok = client.post(
        f"/api/v1/institutions/applications/{app_id}/documents",
        headers={"X-Status-Token": "wrong-token-12345678901234567890"},
        files={"file": ("auth.pdf", io.BytesIO(_tiny_pdf()), "application/pdf")},
        data={"doc_kind": "authorization_letter"},
    )
    assert bad_tok.status_code == 404

    fake_pdf = client.post(
        f"/api/v1/institutions/applications/{app_id}/documents",
        headers={"X-Status-Token": status_token},
        files={"file": ("fake.pdf", io.BytesIO(b"not a real pdf"), "application/pdf")},
        data={"doc_kind": "authorization_letter"},
    )
    assert fake_pdf.status_code == 422

    up = client.post(
        f"/api/v1/institutions/applications/{app_id}/documents",
        headers={"X-Status-Token": status_token},
        files={"file": ("auth_letter.pdf", io.BytesIO(_tiny_pdf()), "application/pdf")},
        data={"doc_kind": "authorization_letter"},
    )
    assert up.status_code == 201, up.text
    doc_id = up.json()["id"]

    # 6. Status endpoint shows pending & never returns password hash
    st = client.get("/api/v1/institutions/applications/status", headers={"X-Status-Token": status_token})
    assert st.status_code == 200, st.text
    st_json = st.json()
    assert st_json["status"] == "pending"
    assert len(st_json["documents"]) == 1
    assert "applicant_password_hash" not in st_json

    # 7. Unauthenticated cannot hit founder endpoints
    assert client.get("/api/v1/institutions/founder/applications").status_code == 401
    assert client.get(f"/api/v1/institutions/founder/applications/{app_id}/documents/{doc_id}").status_code == 401
    assert (
        client.post(
            f"/api/v1/institutions/founder/applications/{app_id}/decision",
            json={"decision": "approved"},
        ).status_code
        == 401
    )

    # 8. Founder lists application, sees notification, views encrypted document (audit-logged)
    listed = client.get("/api/v1/institutions/founder/applications?status_filter=pending", headers=founder_headers)
    assert listed.status_code == 200
    assert any(row["id"] == app_id for row in listed.json())

    dl = client.get(
        f"/api/v1/institutions/founder/applications/{app_id}/documents/{doc_id}",
        headers=founder_headers,
    )
    assert dl.status_code == 200
    assert dl.content == _tiny_pdf()
    assert dl.headers["x-content-type-options"] == "nosniff"

    # 9. Founder approves -> activates college, domain, policy, account (college_admin), primary_college_admin appointment
    approve = client.post(
        f"/api/v1/institutions/founder/applications/{app_id}/decision",
        headers=founder_headers,
        json={"decision": "approved", "review_note": "Verified authorization letter."},
    )
    assert approve.status_code == 200, approve.text
    ap = approve.json()
    assert ap["status"] == "approved"
    assert ap["reused_existing_college"] is False
    assert domain in ap["activated_domains"]

    # 10. Double approval is blocked with 409
    dup_approve = client.post(
        f"/api/v1/institutions/founder/applications/{app_id}/decision",
        headers=founder_headers,
        json={"decision": "approved"},
    )
    assert dup_approve.status_code == 409

    # 11. Upload after approval is blocked (409)
    late_up = client.post(
        f"/api/v1/institutions/applications/{app_id}/documents",
        headers={"X-Status-Token": status_token},
        files={"file": ("late.pdf", io.BytesIO(_tiny_pdf()), "application/pdf")},
        data={"doc_kind": "other"},
    )
    assert late_up.status_code == 409

    # 12. Newly approved primary college admin can log in and has role='college_admin'
    login_ok = client.post(
        "/api/v1/auth/login",
        json={"email": admin_email, "password": "AdminStrongPassword!123", "device_label": "android"},
    )
    assert login_ok.status_code == 200, login_ok.text
    admin_tok = login_ok.json()["access_token"]
    assert login_ok.json()["user"]["role"] == "college_admin"
    assert login_ok.json()["user"]["status"] == "active"

    # 13. Non-founder (even college_admin!) is forbidden from founder onboarding endpoints
    admin_headers = {"Authorization": f"Bearer {admin_tok}"}
    assert client.get("/api/v1/institutions/founder/applications", headers=admin_headers).status_code == 403
    assert client.get(f"/api/v1/institutions/founder/applications/{app_id}/documents/{doc_id}", headers=admin_headers).status_code == 403

    # 14. Verify DB records, RLS-safe policy, appointment, and audit entries
    db = SessionLocal()
    try:
        set_rls_context(db, is_founder=True, is_system=True, current_user_id=founder_id)
        college_id = uuid.UUID(ap["college_id"])
        admin_user_id = uuid.UUID(ap["primary_admin_user_id"])

        dom_row = db.query(CollegeDomain).filter(CollegeDomain.domain == domain).one()
        assert dom_row.is_active is True
        assert dom_row.college_id == college_id

        appt = (
            db.query(CollegeAdminAppointment)
            .filter(CollegeAdminAppointment.college_id == college_id, CollegeAdminAppointment.user_id == admin_user_id)
            .one()
        )
        assert appt.position == "primary_college_admin"
        assert appt.status == "active"
        assert appt.appointed_by_user_id == founder_id

        pol = db.query(CollegeVerificationPolicy).filter(CollegeVerificationPolicy.college_id == college_id).one()
        assert pol.student_id_prefix == "25"
        assert pol.faculty_id_prefix == "EMP"
        assert pol.require_id_verification_self_reg is True
        assert pol.require_id_verification_bulk is True

        fp = db.query(FacultyProfile).filter(FacultyProfile.user_id == admin_user_id).one()
        assert fp.employee_id == "EMP001"

        actions = {
            a.action
            for a in db.query(AuditLog).filter(AuditLog.entity_id.in_([app_id, doc_id])).all()
        }
        assert "institution.application_submitted" in actions
        assert "institution.document_uploaded" in actions
        assert "founder.institution_document_viewed" in actions
        assert "founder.institution_application_approved" in actions

        f_notes = (
            db.query(Notification)
            .filter(Notification.user_id == founder_id, Notification.category == "institution_application")
            .all()
        )
        assert len(f_notes) >= 1

        # Verify RLS hides institution_applications & documents without founder/system context
        set_rls_context(db, is_founder=False, is_system=False, college_id=college_id, current_user_id=admin_user_id)
        assert db.query(InstitutionApplication).count() == 0
        assert db.query(InstitutionOnboardingDocument).count() == 0
    finally:
        db.close()


def test_existing_college_inactive_domain_reactivation_and_rejection(tmp_path, monkeypatch):
    from app.core.config import get_settings

    settings = get_settings()
    monkeypatch.setattr(settings, "local_storage_dir", str(tmp_path / "enc"))
    monkeypatch.setattr(settings, "mail_outbox_dir", str(tmp_path / "mail"))
    founder_tok, founder_id = _make_founder_token()
    founder_headers = {"Authorization": f"Bearer {founder_tok}"}

    uniq = uuid.uuid4().hex[:8]
    slug = f"snuc-test-{uniq}"
    domain = f"snuc-test-{uniq}.edu.in"

    # Seed an existing college with an INACTIVE domain and NO active primary admin
    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        existing_c = College(name="SNUC Test Existing", slug=slug, city="Chennai", is_active=True, verification_suspended=False)
        db.add(existing_c)
        db.flush()
        db.add(CollegeDomain(college_id=existing_c.id, domain=domain, allowed_role="both", is_active=False))
        db.commit()
        existing_cid = existing_c.id
    finally:
        db.close()

    # 1. Submit and REJECT first application -> preserves record & keeps domain inactive
    r1 = client.post("/api/v1/institutions/applications", json=_valid_app_payload(slug, domain, f"first@{domain}", "EMP101"))
    assert r1.status_code == 201, r1.text
    assert r1.json()["existing_college_matched"] is True
    app1_id = r1.json()["id"]

    rej = client.post(
        f"/api/v1/institutions/founder/applications/{app1_id}/decision",
        headers=founder_headers,
        json={"decision": "rejected", "review_note": "Missing authorization signature"},
    )
    assert rej.status_code == 200
    assert rej.json()["status"] == "rejected"

    db = SessionLocal()
    try:
        set_rls_context(db, is_system=True)
        assert db.query(CollegeDomain).filter(CollegeDomain.domain == domain).one().is_active is False
        assert db.query(User).filter(User.email == f"first@{domain}").first() is None
        assert db.query(InstitutionApplication).filter(InstitutionApplication.id == uuid.UUID(app1_id)).one().status == "rejected"
    finally:
        db.close()

    # 2. Submit fresh application after rejection -> approved & reuses existing college record
    r2 = client.post("/api/v1/institutions/applications", json=_valid_app_payload(slug, domain, f"second@{domain}", "EMP102"))
    assert r2.status_code == 201, r2.text
    app2_id = r2.json()["id"]

    ap = client.post(
        f"/api/v1/institutions/founder/applications/{app2_id}/decision",
        headers=founder_headers,
        json={"decision": "approved", "review_note": "Approved after resubmission"},
    )
    assert ap.status_code == 200, ap.text
    assert ap.json()["reused_existing_college"] is True
    assert ap.json()["college_id"] == str(existing_cid)

    db = SessionLocal()
    try:
        set_rls_context(db, is_founder=True, is_system=True, current_user_id=founder_id)
        assert db.query(CollegeDomain).filter(CollegeDomain.domain == domain).one().is_active is True
        # No duplicate college row was created
        assert db.execute(text("SELECT count(*) FROM colleges WHERE slug = :s"), {"s": slug}).scalar() == 1
    finally:
        db.close()

    # 3. Attempting another application for the same now-active domain/college is blocked (409)
    r3 = client.post("/api/v1/institutions/applications", json=_valid_app_payload(slug, domain, f"third@{domain}", "EMP103"))
    assert r3.status_code == 409

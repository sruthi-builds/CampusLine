"""Reusable content moderation utility for user-generated text.

Replaces abusive, explicit, or profane terms with asterisks (`*`) of equal length
before content is persisted or broadcast via WebSockets.

Design goals:
- Word-boundary matching so harmless substrings (e.g. "classic", "assume", "class",
  "assassin", "cocktail", "button", "analytics", "basement") are never censored.
- Handles mixed casing, repeated letters (e.g. "shiiit"), basic leetspeak
  substitutions (e.g. "sh1t", "b!tch", "a$$"), and simple separator obfuscation
  (e.g. "f.u.c.k", "f*ck", "f u c k").
- Preserves surrounding punctuation, whitespace, newlines, and normal prose.
"""

from __future__ import annotations

import re

# Core lowercase canonical terms (strictly abusive/explicit/profane — no harmless words).
_BLOCKED_TERMS: tuple[str, ...] = (
    "fuck",
    "fucker",
    "fucking",
    "fucked",
    "motherfucker",
    "shit",
    "shitty",
    "bullshit",
    "bitch",
    "bitches",
    "asshole",
    "bastard",
    "dickhead",
    "cunt",
    "whore",
    "slut",
    "retard",
    "retarded",
    "nigger",
    "nigga",
    "faggot",
    "pussy",
    "cocksucker",
    "porn",
    "pornography",
    "chutiya",
    "madarchod",
    "bhenchod",
    "behenchod",
    "gaand",
    "harami",
)

# Character class mapping for basic leetspeak / symbol substitution.
_CHAR_MAP: dict[str, str] = {
    "a": r"[a@4*]",
    "b": r"[b8*]",
    "c": r"[c*]",
    "d": r"[d*]",
    "e": r"[e3*]",
    "f": r"[f*]",
    "g": r"[g9*]",
    "h": r"[h*]",
    "i": r"[i1!|*]",
    "j": r"[j*]",
    "k": r"[k*]",
    "l": r"[l1|*]",
    "m": r"[m*]",
    "n": r"[n*]",
    "o": r"[o0*]",
    "p": r"[p*]",
    "q": r"[q*]",
    "r": r"[r*]",
    "s": r"[s$5*]",
    "t": r"[t7+*]",
    "u": r"[uv*]",
    "v": r"[v*]",
    "w": r"[w*]",
    "x": r"[x*]",
    "y": r"[y*]",
    "z": r"[z2*]",
}

# Optional separator between characters for obfuscation like "f.u.c.k" or "f-u-c-k".
_SEP = r"[\s._\-]*"


def _compile_term_pattern(term: str) -> re.Pattern[str]:
    pieces: list[str] = []
    for ch in term:
        cls = _CHAR_MAP.get(ch, re.escape(ch))
        pieces.append(f"{cls}+")
    body = _SEP.join(pieces)
    # Require non-alphanumeric word boundaries on both sides (start/end of string or punctuation/space).
    return re.compile(rf"(?<![A-Za-z0-9]){body}(?![A-Za-z0-9])", re.IGNORECASE)


def _compile_all_patterns() -> list[re.Pattern[str]]:
    # Longest first so e.g. "motherfucker" masks completely before "fuck".
    ordered = sorted(_BLOCKED_TERMS, key=len, reverse=True)
    return [_compile_term_pattern(term) for term in ordered]


_PATTERNS: list[re.Pattern[str]] = _compile_all_patterns()

# Simple plain-word check without separators for short/high-collision words.
# Ensure "a s s" or obfuscated "f u c k" matches, while avoiding normal multi-word sequences
# by requiring at least one exact separator-free match OR single-char spacing.
def moderate_text(text: str | None) -> str | None:
    """Return `text` with inappropriate words replaced by `*` (or `None` if `text` is `None`).

    All pattern matches are collected against the original unmasked string and merged in
    a single pass so masked `*` characters can never trigger a second pattern (e.g. turning
    a trailing `!` into `*` as an obfuscated `i`).
    """
    if text is None or not text:
        return text
    spans: list[tuple[int, int]] = []
    for pat in _PATTERNS:
        for match in pat.finditer(text):
            spans.append(match.span())
    if not spans:
        return text
    spans.sort()
    merged: list[tuple[int, int]] = [spans[0]]
    for start, end in spans[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    chars = list(text)
    for start, end in merged:
        for idx in range(start, end):
            if not chars[idx].isspace():
                chars[idx] = "*"
    return "".join(chars)


def moderate_str(text: str) -> str:
    """Non-optional wrapper around `moderate_text`."""
    return moderate_text(text) or ""


def moderate_str_list(items: list[str] | None) -> list[str]:
    """Moderate every string inside a list while preserving list order."""
    if not items:
        return []
    return [moderate_str(item) for item in items]

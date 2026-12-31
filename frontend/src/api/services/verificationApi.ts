import { apiRequest, resolveV1Path } from '../http';
import {
  appendFileToFormData,
  IMAGE_UPLOAD_RULE,
  PickedUploadFile,
  uploadMultipart,
  validatePickedFile,
} from '../multipart';
import type { VerificationStatusOut, VerificationSubmitOut } from '../types';

export const verificationApi = {
  getStatus: () => apiRequest<VerificationStatusOut>('/verification/status'),

  /**
   * Submits a real camera-captured College ID image as multipart/form-data.
   * Field names match Backend V1 `verification.py:submit_id_check`:
   *   - `id_card`: UploadFile (JPEG/PNG/WebP <= 10 MB)
   *   - `capture_source`: "camera"
   */
  submitIdCheck: (file: PickedUploadFile): Promise<VerificationSubmitOut> => {
    validatePickedFile(file, IMAGE_UPLOAD_RULE);
    const formData = new FormData();
    appendFileToFormData(formData, 'id_card', file);
    formData.append('capture_source', 'camera');
    return uploadMultipart<VerificationSubmitOut>('/verification/id-check', formData);
  },

  getMyFilePath: (fileId: string): string =>
    resolveV1Path(`/verification/my-files/${encodeURIComponent(fileId)}`),
};

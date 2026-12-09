import re
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from schemas.pre_admission_payloads import AdmissionDecisionPayload, UpdateInterviewStatusPayload
from utils.file_upload import save_upload
from utils.pre_admission.program_capacity import (
    get_program_applicants_count,
    with_capacity_status_list,
)


class FakeCollection:
    def __init__(self, documents):
        self.documents = documents
        self.count_query = None
        self.find_calls = 0

    def count_documents(self, query):
        self.count_query = query
        return 0

    def find(self, query, projection):
        self.find_calls += 1
        return self.documents


class FakeUpload:
    def __init__(self, filename, content_type, content):
        self.filename = filename
        self.content_type = content_type
        self.content = content

    async def read(self):
        return self.content


class ProgramCapacityTests(unittest.TestCase):
    def test_application_count_query_requires_submission_and_excludes_rejections(self):
        collection = FakeCollection([])

        get_program_applicants_count(
            collection,
            "2026-2027",
            {"name": "Bachelor of Science in Information Technology", "abbreviation": "BSIT"},
        )

        conditions = collection.count_query["$and"]
        self.assertIn({"$or": [{"isSubmitted": True}, {"is_submitted": True}]}, conditions)
        status_filter = conditions[2]
        self.assertIn("Rejected", status_filter["slotStatus"]["$nin"])
        self.assertIn("rejected", status_filter["status"]["$nin"])

    def test_batch_capacity_counts_only_submitted_non_rejected_applicants(self):
        course_name = "Bachelor of Science in Information Technology"
        collection = FakeCollection([
            {"firstChoice": course_name, "isSubmitted": True, "admissionStatus": "Pending"},
            {"firstChoice": course_name, "isSubmitted": True, "status": "Rejected"},
            {"firstChoice": course_name, "admissionStatus": "Pending"},
            {"activeProgram": course_name, "is_submitted": True, "admissionStatus": "Forfeit"},
            {
                "activeProgram": course_name,
                "isSubmitted": True,
                "slotStatus": "Admitted",
                "admissionStatus": "Admitted",
            },
        ])

        results = with_capacity_status_list(
            [
                {
                    "_id": "course-1",
                    "name": course_name,
                    "abbreviation": "BSIT",
                    "applicationLimit": 2,
                    "limit": 1,
                }
            ],
            collection,
            "2026-2027",
        )

        self.assertEqual(collection.find_calls, 1)
        self.assertEqual(results[0]["applicants"], 2)
        self.assertEqual(results[0]["seated"], 1)
        self.assertTrue(results[0]["isApplicationLimitReached"])
        self.assertTrue(results[0]["isFull"])


class PayloadAlignmentTests(unittest.TestCase):
    def test_interview_status_accepts_canonical_and_legacy_field_names(self):
        self.assertEqual(
            UpdateInterviewStatusPayload(interviewStatus="Passed").interviewStatus,
            "Passed",
        )
        self.assertEqual(
            UpdateInterviewStatusPayload(status="Failed").interviewStatus,
            "Failed",
        )

    def test_admission_decision_does_not_require_unused_applicant_id(self):
        payload = AdmissionDecisionPayload(isAccepted=True)
        self.assertTrue(payload.isAccepted)
        self.assertIsNone(payload.applicantId)


class FileUploadTests(unittest.IsolatedAsyncioTestCase):
    @patch("utils.file_upload.cloudinary.uploader.upload", return_value={"secure_url": "https://cdn.example/file"})
    async def test_photo_upload_uses_unique_name_and_rejects_webp(self, upload_mock):
        result = await save_upload(
            FakeUpload("photo.jpg", "image/jpeg", b"\xff\xd8sample"),
            "photo",
        )
        self.assertEqual(result, "https://cdn.example/file")
        public_id = upload_mock.call_args.kwargs["public_id"]
        self.assertRegex(public_id, re.compile(r"^photo-\d+-[0-9a-f]{8}$"))

        with self.assertRaises(HTTPException) as raised:
            await save_upload(FakeUpload("photo.webp", "image/webp", b"RIFF"), "photo")
        self.assertEqual(raised.exception.status_code, 400)

    @patch("builtins.open", side_effect=OSError("disk unavailable"))
    @patch("utils.file_upload.cloudinary.uploader.upload", side_effect=RuntimeError("cloud unavailable"))
    async def test_upload_failure_returns_explicit_server_error(self, _upload_mock, _open_mock):
        with self.assertRaises(HTTPException) as raised:
            await save_upload(
                FakeUpload("document.pdf", "application/pdf", b"%PDF sample"),
                "documents",
            )
        self.assertEqual(raised.exception.status_code, 500)
        self.assertEqual(raised.exception.detail, "File upload service failed. Please try again.")


if __name__ == "__main__":
    unittest.main()

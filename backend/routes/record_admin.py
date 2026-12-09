# routes/record_admin.py
from fastapi import APIRouter, HTTPException, Body
from datetime import datetime
from bson import ObjectId
import uuid
from database import db, student_collection, settings_collection

router = APIRouter(prefix="/api/student/records", tags=["Admin Student Records"])

studentsnotif_col = db["studentsnotif"]
archived_requests_col = db["archived_requests"]

DEFAULT_DOCUMENTS = [
    "Certificate of Registration (COR)",
    "Certificate of Grades (COG)",
    "Transcript of Records (TOR)",
]

DEFAULT_REASONS = [
    "Scholarship Application / Renewal",
    "Employment",
    "Internship",
    "Licensure Application",
    "Transfer/Honorable Dismissal",
    "Personal Record",
]


@router.get("/all")
def get_all_active_records():
    """Gathers all non-archived active student requests from students collection."""
    all_requests = []
    
    cursor = student_collection.find({"record_requests": {"$exists": True, "$ne": []}})

    for student in cursor:
        student_num = str(student.get("studentNumber") or student.get("student_number") or "")
        first_name = student.get("firstName") or student.get("first_name") or ""
        last_name = student.get("lastName") or student.get("last_name") or ""
        student_name = f"{first_name} {last_name}".strip() or f"Student {student_num}"

        req_list = student.get("record_requests", [])
        for idx, req in enumerate(req_list):
            if req.get("archived") is True:
                continue

            req_copy = dict(req)
            req_copy["requestIndex"] = idx
            req_copy["studentNumber"] = student_num
            req_copy["studentName"] = req.get("studentName") or student_name
            if "id" not in req_copy or not req_copy["id"]:
                req_copy["id"] = str(req.get("_id", f"{student_num}_{idx}"))
            all_requests.append(req_copy)

    # Sort newest first
    all_requests.sort(
        key=lambda x: str(x.get("createdAt", "") or x.get("dateRequested", "")),
        reverse=True
    )

    return {"requests": all_requests}


@router.post("/status-update")
def update_record_status(payload: dict = Body(...)):
    """
    Updates request status inside student's record_requests array,
    archives the request into archived_requests when 'Ready for Pickup',
    and sends an in-app notification to studentsnotif collection.
    """
    s_num = str(payload.get("studentNumber", ""))
    req_id = payload.get("requestId")
    req_idx = payload.get("requestIndex")
    new_status = payload.get("newStatus", "Pending")

    student = student_collection.find_one({
        "$or": [
            {"studentNumber": s_num},
            {"student_number": s_num},
            {"studentNumber": int(s_num) if s_num.isdigit() else s_num}
        ]
    })

    if not student:
        raise HTTPException(status_code=404, detail="Student not found")

    first_name = student.get("firstName") or student.get("first_name") or ""
    last_name = student.get("lastName") or student.get("last_name") or ""
    student_name = f"{first_name} {last_name}".strip() or f"Student {s_num}"

    requests = student.get("record_requests", [])
    target_idx = -1

    for idx, r in enumerate(requests):
        r_id = str(r.get("id") or r.get("_id") or "")
        if (req_id and r_id == str(req_id)) or (req_idx is not None and idx == req_idx):
            target_idx = idx
            break

    if target_idx == -1:
        raise HTTPException(status_code=404, detail="Record request not found")

    target_req = requests[target_idx]
    doc_type = target_req.get("documentType", "Document")
    record_id = str(target_req.get("id") or target_req.get("_id") or f"{s_num}_{target_idx}")
    now_utc = datetime.utcnow()

    target_req["id"] = record_id
    target_req["status"] = new_status
    target_req["updatedAt"] = now_utc.isoformat()

    if new_status.lower() == "ready for pickup":
        target_req["archived"] = True

        archived_doc = {
            "id": record_id,
            "studentNumber": s_num,
            "studentName": target_req.get("studentName") or student_name,
            "documentType": doc_type,
            "yearSemester": target_req.get("yearSemester", "N/A"),
            "reason": target_req.get("reason", ""),
            "dateRequested": target_req.get("dateRequested", ""),
            "status": new_status,
            "createdAt": target_req.get("createdAt") or now_utc.isoformat(),
            "archivedAt": now_utc,
        }

        archived_requests_col.update_one(
            {"id": record_id},
            {"$set": archived_doc},
            upsert=True
        )

        new_notification = {
            "id": f"notif_{uuid.uuid4().hex[:8]}",
            "studentNumber": s_num,
            "title": "Document Request Ready for Pickup",
            "message": f"Your requested {doc_type} is now ready for pickup at the Registrar's Office.",
            "meta": "System | Records Request",
            "read": False,
            "link": "/Records_request",
            "createdAt": now_utc.isoformat() + "Z"
        }

        studentsnotif_col.insert_one(new_notification)
    else:
        target_req["archived"] = False

    requests[target_idx] = target_req

    # Update student record_requests
    student_collection.update_one(
        {"_id": student["_id"]},
        {"$set": {"record_requests": requests}}
    )

    return {"message": f"Status updated to {new_status} and student notified."}


@router.post("/admin-delete")
def delete_record_admin(payload: dict = Body(...)):
    s_num = str(payload.get("studentNumber", ""))
    req_id = payload.get("requestId")
    req_idx = payload.get("requestIndex")

    student = student_collection.find_one({
        "$or": [
            {"studentNumber": s_num},
            {"student_number": s_num},
            {"studentNumber": int(s_num) if s_num.isdigit() else s_num}
        ]
    })

    if student:
        requests = student.get("record_requests", [])
        target_idx = -1
        for idx, r in enumerate(requests):
            r_id = str(r.get("id") or r.get("_id") or "")
            if (req_id and r_id == str(req_id)) or (req_idx is not None and idx == req_idx):
                target_idx = idx
                break

        if target_idx != -1:
            requests.pop(target_idx)
            student_collection.update_one(
                {"_id": student["_id"]},
                {"$set": {"record_requests": requests}}
            )
            return {"message": "Request deleted"}

    return {"message": "Request could not be deleted"}


# =======================================================
# ARCHIVED REQUESTS
# =======================================================
@router.get("/archived")
def get_archived_requests():
    cursor = archived_requests_col.find().sort("archivedAt", -1)
    archived_list = []
    for doc in cursor:
        doc["_id"] = str(doc["_id"])
        if isinstance(doc.get("createdAt"), datetime):
            doc["createdAt"] = doc["createdAt"].isoformat()
        if isinstance(doc.get("archivedAt"), datetime):
            doc["archivedAt"] = doc["archivedAt"].isoformat()
        archived_list.append(doc)

    return {"archived": archived_list}


@router.delete("/archived/delete/{archive_id}")
def delete_archived_request(archive_id: str):
    query = [{"id": archive_id}]
    if ObjectId.is_valid(archive_id):
        query.append({"_id": ObjectId(archive_id)})

    result = archived_requests_col.delete_one({"$or": query})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Archived record not found.")

    return {"message": "Archived request permanently deleted."}


# =======================================================
# RECORDS CONFIGURATION (DOCUMENT TYPES & REASONS)
# =======================================================
@router.get("/reasons")
def get_request_reasons():
    settings = settings_collection.find_one({"type": "request_reasons"})
    if not settings or "reasons" not in settings:
        return {"reasons": DEFAULT_REASONS}
    return {"reasons": settings["reasons"]}


@router.post("/reasons/update")
def update_request_reasons(payload: dict = Body(...)):
    reasons_list = payload.get("reasons", [])
    if not isinstance(reasons_list, list):
        raise HTTPException(status_code=400, detail="Invalid data format.")

    cleaned_reasons = [
        str(r).strip()
        for r in reasons_list
        if str(r).strip() and str(r).strip() != "Others (Please specify)"
    ]

    settings_collection.update_one(
        {"type": "request_reasons"},
        {"$set": {"reasons": cleaned_reasons, "updatedAt": datetime.utcnow()}},
        upsert=True
    )
    return {"message": "Reasons updated successfully.", "reasons": cleaned_reasons}


@router.get("/config")
def get_records_config():
    doc_settings = settings_collection.find_one({"type": "request_documents"})
    reason_settings = settings_collection.find_one({"type": "request_reasons"})

    docs = doc_settings.get("documents", DEFAULT_DOCUMENTS) if doc_settings else DEFAULT_DOCUMENTS
    reasons = reason_settings.get("reasons", DEFAULT_REASONS) if reason_settings else DEFAULT_REASONS

    return {"documents": docs, "reasons": reasons}


@router.post("/config/update")
def update_records_config(payload: dict = Body(...)):
    docs_list = payload.get("documents")
    reasons_list = payload.get("reasons")

    if docs_list is not None:
        custom_docs = [str(d).strip() for d in docs_list if str(d).strip()]
        for req_doc in DEFAULT_DOCUMENTS:
            if req_doc not in custom_docs:
                custom_docs.insert(0, req_doc)

        settings_collection.update_one(
            {"type": "request_documents"},
            {"$set": {"documents": custom_docs, "updatedAt": datetime.utcnow()}},
            upsert=True
        )

    if reasons_list is not None:
        cleaned_reasons = [
            str(r).strip()
            for r in reasons_list
            if str(r).strip() and str(r).strip() != "Others (Please specify)"
        ]

        settings_collection.update_one(
            {"type": "request_reasons"},
            {"$set": {"reasons": cleaned_reasons, "updatedAt": datetime.utcnow()}},
            upsert=True
        )

    return {"message": "Request configurations updated successfully."}
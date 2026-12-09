import os
import time
import uuid
import asyncio
from fastapi import UploadFile, HTTPException
import cloudinary
import cloudinary.uploader

if os.getenv("CLOUDINARY_URL"):
    cloudinary.config()
elif os.getenv("CLOUDINARY_CLOUD_NAME"):
    cloudinary.config(
        cloud_name=os.getenv("CLOUDINARY_CLOUD_NAME"),
        api_key=os.getenv("CLOUDINARY_API_KEY"),
        api_secret=os.getenv("CLOUDINARY_API_SECRET")
    )

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)

ALLOWED_EXTENSIONS = {".jpeg", ".jpg", ".png", ".webp", ".jfif", ".pdf", ".csv", ".xlsx", ".xls"}
ALLOWED_MIMETYPES = {
    "image/jpeg", "image/jpg", "image/png", "image/webp", "image/jfif",
    "application/pdf", "text/csv", 
    "application/vnd.ms-excel", 
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
}

MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB limit

def validate_magic_bytes(content: bytes, ext: str):
    """Validate magic file signatures to prevent executable files disguised with innocent extensions."""
    if ext in [".jpg", ".jpeg", ".jfif"] and not content.startswith(b"\xff\xd8"):
        raise HTTPException(status_code=400, detail="Invalid file: JPEG/JFIF image signature does not match.")
    elif ext == ".png" and not content.startswith(b"\x89PNG\r\n\x1a\n"):
        raise HTTPException(status_code=400, detail="Invalid file: PNG image signature does not match.")
    elif ext == ".webp" and not (content.startswith(b"RIFF") and len(content) >= 12 and content[8:12] == b"WEBP"):
        raise HTTPException(status_code=400, detail="Invalid file: WEBP image signature does not match.")
    elif ext == ".pdf" and not content.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Invalid file: PDF document signature does not match.")

async def save_upload(file: UploadFile, fieldname: str):
    # 1. Sanitize filename and check Extension & MIME Type
    clean_name = os.path.basename(file.filename or "")
    ext = os.path.splitext(clean_name)[1].lower()

    allowed_extensions = ALLOWED_EXTENSIONS
    allowed_mimetypes = ALLOWED_MIMETYPES
    error_message = "Error: Only Images (JPEG, PNG, WEBP), PDFs, CSV, and Excel spreadsheets are allowed!"
    if fieldname == "photo":
        allowed_extensions = {".jpeg", ".jpg", ".png"}
        allowed_mimetypes = {"image/jpeg", "image/jpg", "image/png"}
        error_message = "Only JPEG, JPG, or PNG image files are accepted for applicant photo."
    elif fieldname == "documents":
        allowed_extensions = {".jpeg", ".jpg", ".png", ".pdf"}
        allowed_mimetypes = {"image/jpeg", "image/jpg", "image/png", "application/pdf"}
        error_message = "Only JPEG, JPG, PNG, or PDF files are accepted for applicant documents."

    content_type = (file.content_type or "").lower()
    if (
        not ext
        or ext not in allowed_extensions
        or (content_type and content_type not in allowed_mimetypes)
    ):
        raise HTTPException(status_code=400, detail=error_message)
        
    # 2. Check size and read content
    content = await file.read()
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=400, detail="Error: File is too large. Limit is 10MB.")

    # 3. Validate magic bytes header for binary media
    validate_magic_bytes(content, ext)
        
    # 4. Generate unique filename prefix
    timestamp = int(time.time() * 1000)
    public_id = f"{fieldname}-{timestamp}-{uuid.uuid4().hex[:8]}"
    
    # 5. Upload to Cloudinary cloud bucket directly from memory (with local storage fallback)
    try:
        result = await asyncio.to_thread(
            cloudinary.uploader.upload,
            content,
            public_id=public_id,
            folder="btech_admission",
            resource_type="auto"
        )
        secure_url = result.get("secure_url")
        if secure_url:
            return secure_url
        raise RuntimeError("Cloudinary did not return a secure URL.")
    except Exception as e:
        print(f"[STORAGE ERROR] Cloudinary Upload Notice: {e}. Saving to local storage.")
        new_filename = f"{public_id}{ext}"
        file_path = os.path.join(UPLOAD_DIR, new_filename)
        try:
            with open(file_path, "wb") as f:
                f.write(content)
        except OSError as storage_error:
            print(f"[STORAGE ERROR] Local upload fallback failed: {storage_error}")
            raise HTTPException(
                status_code=500,
                detail="File upload service failed. Please try again."
            ) from storage_error
        return f"/uploads/{new_filename}"
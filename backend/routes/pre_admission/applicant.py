import os
import json
import random
import string
import uuid
import re
import jwt
import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from email.mime.application import MIMEApplication
from datetime import datetime, timedelta, timezone
from routes.pre_admission.admin import fix_ids
from utils.pre_admission.pdf_generator import generate_application_form_pdf
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Body, Request
from bson import ObjectId
from passlib.context import CryptContext

from database import applicant_collection, settings_collection, notification_collection, user_collection, db
from middlewares.auth import get_current_user, applicant_only
from utils.file_upload import save_upload
from utils.pre_admission.limiter import limiter
from utils.pre_admission.program_capacity import find_course_by_name, with_capacity_status
from schemas.pre_admission_payloads import AcceptOfferPayload, AdmissionDecisionPayload

router = APIRouter(prefix="/api/applicant", tags=["Applicant"])
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
SECRET_KEY = os.getenv("JWT_SECRET")

def sanitize_ph_phone(phone_str: str) -> str:
    """Standardizes Philippine phone numbers to 09XXXXXXXXX format."""
    if not phone_str:
        return ""
    clean = re.sub(r"[^\d+]", "", str(phone_str).strip())
    if clean.startswith("+63"):
        clean = "0" + clean[3:]
    elif clean.startswith("63") and len(clean) == 12:
        clean = "0" + clean[2:]
    elif clean.startswith("9") and len(clean) == 10:
        clean = "0" + clean
    return clean

# ==========================================
# AUTHENTICATION
# ==========================================

@router.post("/send-signup-otp")
@limiter.limit("5/minute")
async def send_signup_otp(request: Request, payload: dict = Body(...)):
    email = payload.get("email", "").strip().lower()
    if applicant_collection.find_one({"email": email}):
        raise HTTPException(status_code=400, detail="An account with this email already exists.")

    otp_code = str(random.randint(100000, 999999))
    
    # Save temporary OTP for registration (expires in 10 minutes)
    db.otps.update_one(
        {"email": email},
        {"$set": {"otp": otp_code, "expire": datetime.utcnow() + timedelta(minutes=10)}},
        upsert=True
    )

    sender = os.getenv("GMAIL_USER")
    mail_pass = os.getenv("GMAIL_PASS")
    if sender and mail_pass:
        try:
            msg = MIMEMultipart()
            msg['From'] = f"Office of Admissions <{sender}>"
            msg['To'] = email
            msg['Subject'] = "Verify Your Email - BTECH Admission"
            body = f"Your email verification code is: {otp_code}\n\nThis code expires in 10 minutes."
            msg.attach(MIMEText(body, 'plain'))
            with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
                server.login(sender, mail_pass)
                server.send_message(msg)
        except Exception as e:
            print("Failed to send signup OTP email:", e)
            raise HTTPException(status_code=500, detail="Failed to send email.")
            
    return {"msg": "Verification code sent."}

@router.post("/register")
async def register(payload: dict = Body(...)):
    settings = settings_collection.find_one({"institute": "Admission"})
    
    # Auto School Year logic
    current_school_year = "2025-2026"
    if settings and settings.get("schoolYear"):
        current_school_year = settings["schoolYear"]
    else:
        today = datetime.now()
        year = today.year
        current_school_year = f"{year}-{year + 1}" if today.month >= 6 else f"{year - 1}-{year}"

    # Check deadlines and status
    if settings:
        if settings.get("admissionStatus") in ["Closed", False]:
            raise HTTPException(status_code=403, detail="Admission is currently CLOSED.")
        
        deadline = settings.get("applicationDeadline")
        
        # Safely convert the database string into a Python datetime object
        if deadline:
            if isinstance(deadline, str):
                try:
                    # Clean up JavaScript ISO strings (e.g., '2024-12-31T23:59:59.000Z')
                    clean_date = deadline.replace("Z", "").split("+")[0]
                    deadline = datetime.fromisoformat(clean_date)
                except ValueError:
                    deadline = None # Ignore deadline if it's an invalid format
                    
            if deadline and datetime.now() > deadline:
                raise HTTPException(status_code=403, detail="Application deadline has passed.")

    email = payload.get("email")
    password = payload.get("password")

    if not email or not isinstance(password, str) or not password:
        raise HTTPException(status_code=400, detail="Missing required fields")
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long.")

    if applicant_collection.find_one({"email": email}):
        raise HTTPException(status_code=400, detail="An account with this email already exists.")

    # --- EMAIL VERIFICATION CHECK ---
    # NOTE: You can comment out this block later during testing if you want to bypass OTP
    provided_otp = payload.get("otp", "").strip()
    otp_record = db.otps.find_one({"email": email})
    
    if not otp_record or otp_record.get("otp") != provided_otp:
        raise HTTPException(status_code=400, detail="Invalid verification code.")
    if datetime.utcnow() > otp_record.get("expire", datetime.utcnow()):
        raise HTTPException(status_code=400, detail="Verification code expired. Please request a new one.")
        
    db.otps.delete_one({"email": email})
    # --------------------------------

    slug = str(uuid.uuid4())
    new_applicant = {
        "email": email,
        "password": pwd_context.hash(password), 
        "schoolYear": current_school_year,
        "isSubmitted": False,
        "admissionStatus": "Pending",
        "tracking_slug": slug,
        "createdAt": datetime.utcnow()
    }
    
    applicant_collection.insert_one(new_applicant)
    return {"msg": "Registered successfully", "tracking_slug": slug}

@router.post("/login")
@limiter.limit("5/minute")
async def login(request: Request, payload: dict = Body(...)):
    email = payload.get("email")
    password = payload.get("password")

    applicant = applicant_collection.find_one({"email": email})
    if not applicant:
        raise HTTPException(status_code=401, detail="Invalid credentials")
        
    stored_password = applicant.get("password", "")
    
    if stored_password.startswith("$2"):
        if not pwd_context.verify(password, stored_password):
            raise HTTPException(status_code=401, detail="Invalid credentials")
    else:
        # Legacy plain-text upgrade
        if stored_password != password:
            raise HTTPException(status_code=401, detail="Invalid credentials")
        applicant_collection.update_one({"_id": applicant["_id"]}, {"$set": {"password": pwd_context.hash(password)}})

    slug = applicant.get("tracking_slug")
    if not slug:
        slug = str(uuid.uuid4())
        applicant_collection.update_one({"_id": applicant["_id"]}, {"$set": {"tracking_slug": slug}})
        applicant["tracking_slug"] = slug

    token = jwt.encode(
        {"id": str(applicant["_id"]), "role": "Applicant", "tracking_slug": slug},
        SECRET_KEY,
        algorithm="HS256"
    )

    return {
        "token": token,
        "applicant": {"id": str(applicant["_id"]), "email": applicant["email"], "tracking_slug": slug}
    }

# ==========================================
# PROFILE MANAGEMENT
# ==========================================

@router.get("/profile")
async def get_profile(user: dict = Depends(applicant_only)):
    applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])}, {"password": 0})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found")
    
    return fix_ids(applicant)

@router.put("/profile")
async def update_profile(
    data: str = Form(...), 
    photo: UploadFile = File(None), 
    user: dict = Depends(applicant_only)
):
    settings = settings_collection.find_one({"institute": "Admission"})
    if settings and settings.get("admissionStatus") in ["Closed", False]:
        raise HTTPException(status_code=403, detail="The admission portal is currently closed. You are in read-only mode.")

    try:
        parsed_data = json.loads(data)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Profile data must be valid JSON.") from exc
    if not isinstance(parsed_data, dict):
        raise HTTPException(status_code=400, detail="Profile data must be a JSON object.")

    applicant_id = user["id"]
    applicant = applicant_collection.find_one({"_id": ObjectId(applicant_id)})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant profile not found.")
    if applicant.get("isSubmitted") and not applicant.get("isUnlocked"):
        raise HTTPException(
            status_code=403,
            detail="Application already submitted. Editing is disabled unless an admin unlocks your profile."
        )

    courses = settings.get("courses", []) if settings else []
    incoming_education = parsed_data.get("education")
    if not isinstance(incoming_education, dict):
        incoming_education = {}
    existing_profile = applicant.get("profile")
    existing_app_details = (
        existing_profile.get("appDetails", {})
        if isinstance(existing_profile, dict)
        else {}
    )
    if not isinstance(existing_app_details, dict):
        existing_app_details = {}
    existing_education = applicant.get("education")
    if not isinstance(existing_education, dict) and isinstance(existing_profile, dict):
        existing_education = existing_profile.get("education")
    if not isinstance(existing_education, dict):
        existing_education = {}
    existing_shs_education = existing_education.get("shs")
    if not isinstance(existing_shs_education, dict):
        existing_shs_education = {}
    root_app_details = applicant.get("appDetails")
    if not isinstance(root_app_details, dict):
        root_app_details = {}
    existing_first_choice = (
        applicant.get("firstChoice")
        or existing_app_details.get("firstChoice")
        or root_app_details.get("firstChoice", "")
    )
    existing_second_choice = (
        applicant.get("secondChoice")
        or existing_app_details.get("secondChoice")
        or root_app_details.get("secondChoice", "")
    )
    first_choice = parsed_data.get("firstChoice")
    second_choice = parsed_data.get("secondChoice")
    effective_first_choice = (
        first_choice if first_choice is not None else existing_first_choice
    )
    effective_second_choice = (
        second_choice if second_choice is not None else existing_second_choice
    )

    def same_program(left, right):
        if not left or not right:
            return False
        if str(left).strip().casefold() == str(right).strip().casefold():
            return True
        left_course = find_course_by_name(courses, str(left))
        right_course = find_course_by_name(courses, str(right))
        if not left_course or not right_course:
            return False
        left_id = str(left_course.get("_id") or "")
        right_id = str(right_course.get("_id") or "")
        return (
            (left_id and left_id == right_id)
            or str(left_course.get("name") or "").strip().casefold()
            == str(right_course.get("name") or "").strip().casefold()
        )

    if (
        (first_choice or second_choice)
        and same_program(effective_first_choice, effective_second_choice)
    ):
        raise HTTPException(status_code=400, detail="First and second choices cannot be the same program.")

    if first_choice or second_choice:
        first_course = find_course_by_name(courses, str(effective_first_choice or ""))
        second_course = find_course_by_name(courses, str(effective_second_choice or ""))
        if second_choice and second_course and (
            second_course.get("hasBoardExam") is True
            or second_course.get("hasBoardExam") == "true"
            or second_course.get("hasBoard") is True
            or second_course.get("hasBoard") == "true"
        ):
            raise HTTPException(
                status_code=400,
                detail="Board exam programs can only be selected as your 1st Choice."
            )

        grade_requirement = (
            first_course.get("gradeRequirement")
            if first_course and first_choice
            else None
        )
        shs_education = incoming_education.get("shs")
        if not isinstance(shs_education, dict):
            shs_education = {}
        effective_gwa = next(
            (
                value for value in (
                    incoming_education.get("gwa"),
                    incoming_education.get("grade11Gwa"),
                    incoming_education.get("seniorHighGwa"),
                    shs_education.get("gwa"),
                    shs_education.get("grade11Gwa"),
                    applicant.get("gwa"),
                    applicant.get("grade11Gwa"),
                    applicant.get("seniorHighGwa"),
                    existing_education.get("gwa"),
                    existing_education.get("grade11Gwa"),
                    existing_education.get("seniorHighGwa"),
                    existing_shs_education.get("gwa"),
                    existing_shs_education.get("grade11Gwa")
                )
                if value not in (None, "")
            ),
            0
        )
        try:
            gwa_value = float(effective_gwa)
            minimum_gwa = float(grade_requirement) if grade_requirement not in (None, "") else 0
        except (TypeError, ValueError):
            gwa_value = 0
            minimum_gwa = 0
        if gwa_value > 0 and minimum_gwa > 0 and gwa_value < minimum_gwa:
            raise HTTPException(
                status_code=400,
                detail=f"A GWA of at least {minimum_gwa:g} is required for {effective_first_choice}."
            )

        school_year = (settings or {}).get("schoolYear") or parsed_data.get("schoolYear")
        for selected_choice, existing_choice in (
            (first_choice, existing_first_choice),
            (second_choice, existing_second_choice)
        ):
            if not selected_choice or same_program(selected_choice, existing_choice):
                continue
            course = find_course_by_name(courses, str(selected_choice))
            if not course:
                continue
            capacity = with_capacity_status(course, applicant_collection, school_year)
            if capacity.get("isApplicationLimitReached") or capacity.get("isFull"):
                raise HTTPException(
                    status_code=400,
                    detail=f"{selected_choice} has reached its application limit or capacity. Please select another program."
                )

    # Duplicate name check
    if not parsed_data.get("education") and parsed_data.get("firstName"):
        duplicate = applicant_collection.find_one({
            "_id": {"$ne": ObjectId(applicant_id)},
            "firstName": {"$regex": f"^{parsed_data['firstName'].strip()}$", "$options": "i"},
            "lastName": {"$regex": f"^{parsed_data['lastName'].strip()}$", "$options": "i"},
            "birthDate": parsed_data.get("birthDate")
        })
        if duplicate:
            applicant_collection.delete_one({"_id": ObjectId(applicant_id)})
            raise HTTPException(status_code=409, detail="Applicant name already exists! ACTION:LOGOUT")

    update_data = {}
    education_fields = ["elementarySchool", "elementaryAddress", "elementaryYear", "juniorHighSchool", "juniorHighAddress", "juniorHighYear", "seniorHighSchool", "seniorHighAddress", "seniorHighYear", "seniorHighGwa", "collegeSchool", "collegeAddress", "collegeYear"]
    
    education_data = parsed_data.get("education")
    if not education_data and any(k in parsed_data for k in education_fields):
        education_data = parsed_data

    if education_data:
        for field in education_fields:
            if field in education_data:
                update_data[field] = education_data[field]
    else:
        # Standard Info
        to_title = lambda s: s.title().strip() if s else ""
        
        update_data["applicantType"] = parsed_data.get("applicantType")
        update_data["schoolYear"] = settings.get("schoolYear") if settings else parsed_data.get("schoolYear")
        update_data["firstChoice"] = parsed_data.get("firstChoice")
        second_choice = parsed_data.get("secondChoice")
        if second_choice:
            all_courses = settings.get("courses", []) if settings else []
            is_second_board = any(
                c.get("name") == second_choice and c.get("hasBoardExam", False)
                for c in all_courses
            )
            if is_second_board:
                raise HTTPException(status_code=400, detail="Board exam programs can only be selected as your 1st Choice.")
        update_data["secondChoice"] = second_choice
        update_data["birthDate"] = parsed_data.get("birthDate")
        update_data["civilStatus"] = parsed_data.get("civilStatus")
        
        update_data["firstName"] = to_title(parsed_data.get("firstName"))
        update_data["middleName"] = to_title(parsed_data.get("middleName"))
        update_data["lastName"] = to_title(parsed_data.get("lastName"))
        update_data["spouseName"] = to_title(parsed_data.get("spouseName"))
        update_data["suffix"] = parsed_data.get("suffix")
        update_data["gender"] = parsed_data.get("gender")
        update_data["placeOfBirth"] = parsed_data.get("placeOfBirth")
        update_data["contactNumber"] = parsed_data.get("contactNumber")

        # Address & Family
        update_data["isSameAddress"] = parsed_data.get("isSameAddress", False)
        
        if "permanentAddress" in parsed_data:
            for k in ["house", "street", "province", "city", "barangay", "zip"]:
                update_data[f"permanent{k.title()}"] = parsed_data["permanentAddress"].get(k)
                
        if "presentAddress" in parsed_data:
            for k in ["house", "street", "province", "city", "barangay", "zip"]:
                update_data[f"present{k.title()}"] = parsed_data["presentAddress"].get(k)

        update_data["fatherName"] = to_title(parsed_data.get("fatherName"))
        update_data["fatherContact"] = parsed_data.get("fatherContact")
        update_data["motherName"] = to_title(parsed_data.get("motherName"))
        update_data["motherContact"] = parsed_data.get("motherContact")

        update_data["disability"] = parsed_data.get("disability", False)
        update_data["indigenous"] = parsed_data.get("indigenous", False)
        update_data["soloParent"] = parsed_data.get("soloParent", False)
        update_data["fourPs"] = parsed_data.get("fourPs", False)

        for field in ("contactNumber", "fatherContact", "motherContact"):
            value = update_data.get(field)
            if value is None:
                continue
            value = str(value).strip()
            if field != "contactNumber" and value.upper() in {
                "N/A", "NONE", "NA", "DECEASED", "NOT APPLICABLE", "NULL"
            }:
                update_data[field] = ""
                continue
            normalized_phone = sanitize_ph_phone(value)
            if normalized_phone and not re.fullmatch(r"09\d{9}", normalized_phone):
                label = {
                    "contactNumber": "Applicant contact number",
                    "fatherContact": "Father's contact number",
                    "motherContact": "Mother's contact number"
                }[field]
                raise HTTPException(
                    status_code=400,
                    detail=f"{label} must start with '09' and be exactly 11 digits."
                )
            update_data[field] = normalized_phone

    # Clean None values
    update_data = {k: v for k, v in update_data.items() if v is not None}

    # Handle file upload
    if photo:
        file_path = await save_upload(photo, "photo")
        update_data["photo"] = f"/{file_path}"

    applicant_collection.update_one({"_id": ObjectId(applicant_id)}, {"$set": update_data})
    updated_applicant = applicant_collection.find_one({"_id": ObjectId(applicant_id)}, {"password": 0})
    
    return fix_ids(updated_applicant)

@router.post("/upload")
async def upload_requirements(
    documents: list[UploadFile] = File(...), 
    user: dict = Depends(applicant_only)
):
    settings = settings_collection.find_one({"institute": "Admission"})
    if settings and settings.get("admissionStatus") in ["Closed", False]:
        raise HTTPException(status_code=403, detail="The admission portal is currently closed. You are in read-only mode.")

    applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found")

    if applicant.get("isSubmitted"):
        raise HTTPException(status_code=403, detail="Application already submitted. Editing is disabled.")

    # Changed from files to documents
    if not documents or len(documents) == 0:
        raise HTTPException(status_code=400, detail="No documents uploaded")

    docs = []
    # Changed from files to documents
    for f in documents:
        file_path = await save_upload(f, "documents")
        docs.append({
            "filename": f.filename,
            "originalName": f.filename,
            "path": f"/{file_path}",
            "uploadedAt": datetime.utcnow()
        })

    applicant_collection.update_one(
        {"_id": ObjectId(user["id"])},
        {"$push": {"documents": {"$each": docs}}}
    )

    if settings and settings.get("notifications", {}).get("docUploads", True):
        try:
            notification_collection.insert_one({
                "institute": "Admission",
                "title": "Documents Uploaded",
                "message": f"{applicant.get('email')} has uploaded {len(documents)} new document(s).",
                "type": "info",
                "isRead": False,
                "createdAt": datetime.utcnow()
            })
        except Exception as e:
            print(f"Notification Error: {e}")

    updated_applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    
    return {
        "msg": "Requirements uploaded successfully",
        "documents": updated_applicant.get("documents", [])
    }

# ==========================================
# FINAL SUBMISSION & UPLOADS
# ==========================================

@router.post("/final-submit")
async def final_submit(
    applicationForm: UploadFile = File(None),
    interviewDate: str = Form(None),
    user: dict = Depends(applicant_only)
):
    settings = settings_collection.find_one({"institute": "Admission"})
    if settings and settings.get("admissionStatus") in ["Closed", False]:
        raise HTTPException(status_code=403, detail="The admission portal is currently closed.")

    applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found")

    if applicant.get("isSubmitted"):
        raise HTTPException(status_code=403, detail="Application already submitted")

    # Gap Finder ID Generator (A-YYYYXXXX)
    applicant_id_str = applicant.get("applicantId")
    if not applicant_id_str:
        current_year = datetime.now().year
        all_apps = applicant_collection.find({"applicantId": {"$regex": f"{current_year}"}})
        
        used_numbers = []
        for app in all_apps:
            app_id = app.get("applicantId", "")
            if not app_id or "-VOID" in app_id: continue
            
            num_str = app_id.replace(f"A-{current_year}", "").replace(str(current_year), "")
            if num_str.isdigit():
                used_numbers.append(int(num_str))
                
        used_numbers.sort()
        sequence = 1
        for num in used_numbers:
            if num == sequence:
                sequence += 1
            elif num > sequence:
                break
                
        applicant_id_str = f"A-{current_year}{str(sequence).zfill(5)}"
        applicant_collection.update_one(
            {"_id": ObjectId(user["id"])}, 
            {"$set": {"applicantId": applicant_id_str}}
        )

    requires_interview = True
    first_choice = applicant.get("firstChoice")
    if settings and "courses" in settings and first_choice:
        course = next((c for c in settings["courses"] if c.get("name") == first_choice), None)
        if course:
            inst_code = course.get("instituteCode") or course.get("institute")
            if inst_code and "institutes" in settings:
                inst = next((i for i in settings["institutes"] if i.get("code") == inst_code or i.get("name") == inst_code or i.get("abbreviation") == inst_code or str(i.get("_id", "")) == str(inst_code)), None)
                if inst and (inst.get("requiresInterview") is False or inst.get("hasInterview") is False):
                    requires_interview = False

    # Finalize Submission
    update_data = {
        "isSubmitted": True,
        "admissionStatus": "Pending",
        "examStatus": "Pending"
    }
    if not requires_interview:
        update_data["interviewScore"] = 50
        update_data["interviewStatus"] = "Passed"
        update_data["interviewRemarks"] = "Auto-credited (No Interview)"
        update_data["isInterviewWaived"] = True
        update_data["isInterviewed"] = False
        update_data["status"] = "For Document Submission"
    else:
        update_data["interviewStatus"] = "Pending"
        update_data["isInterviewWaived"] = False
        update_data["isInterviewed"] = False
        update_data["status"] = "For Interview"

    if interviewDate:
        update_data["interviewDate"] = interviewDate

    applicant_collection.update_one({"_id": ObjectId(user["id"])}, {"$set": update_data})

    # Trigger New App Notification
    if settings and settings.get("notifications", {}).get("emailNewApp", True):
        try:
            first_name = applicant.get('firstName', '')
            last_name = applicant.get('lastName', '')
            notification_collection.insert_one({
                "institute": "Admission",
                "title": "New Application Received",
                "message": f"Applicant {first_name} {last_name} ({applicant_id_str}) has submitted their application.",
                "type": "info",
                "isRead": False,
                "createdAt": datetime.utcnow()
            })
        except Exception as e:
            print(f"Failed to create new app notification: {e}")

    # Send Submission Confirmation Email
    confirmation_sent = False
    sender = os.getenv("GMAIL_USER")
    mail_pass = os.getenv("GMAIL_PASS")
    
    if sender and mail_pass:
        try:
            msg = MIMEMultipart()
            msg['From'] = f"Office of Admissions <{sender}>"
            msg['To'] = applicant.get("email")
            msg['Subject'] = f"Application Received: BTECH - {applicant.get('firstName', '')} {applicant.get('lastName', '')}"
            
            body = (
                f"Dear {applicant.get('firstName', '')},\n\n"
                f"Thank you for applying to Baliwag Polytechnic College.\n"
                f"Your official Applicant ID is: {applicant_id_str}\n\n"
                f"Please monitor your dashboard for updates regarding your interview date.\n"
            )
            msg.attach(MIMEText(body, 'plain'))
            
            with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
                server.login(sender, mail_pass)
                server.send_message(msg)
            confirmation_sent = True
        except Exception as e:
            print("Failed to send confirmation email:", e)
    
    return {
        "msg": "Application successfully submitted",
        "applicantId": applicant_id_str,
        "confirmationEmailSent": confirmation_sent
    }

# ==========================================
# OTP & RECOVERY
# ==========================================

@router.post("/otp/send")
@limiter.limit("5/minute")
async def send_otp(request: Request, payload: dict = Body(...)):
    email = payload.get("email")
    applicant = applicant_collection.find_one({"email": email})
    
    if not applicant:
        raise HTTPException(status_code=404, detail="Email not found.")

    otp_code = str(random.randint(100000, 999999))
    otp_hash = pwd_context.hash(otp_code)
    
    applicant_collection.update_one(
        {"email": email}, 
        {"$set": {
            "otpCodeHash": otp_hash, 
            "otpExpiresAt": datetime.utcnow() + timedelta(minutes=10)
        }}
    )

    # Send actual OTP Email
    sender = os.getenv("GMAIL_USER")
    password = os.getenv("GMAIL_PASS")
    
    if sender and password:
        try:
            msg = MIMEMultipart()
            msg['From'] = f"Office of Admissions <{sender}>"
            msg['To'] = email
            msg['Subject'] = "Your BTECH Verification OTP"
            body = f"Your OTP code is: {otp_code}\n\nThis code will expire in 10 minutes."
            msg.attach(MIMEText(body, 'plain'))
            
            with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
                server.login(sender, password)
                server.send_message(msg)
        except Exception as e:
            print("Failed to send OTP email:", e)
            
    return {"msg": "OTP has been sent to your email."}

@router.post("/otp/verify")
@limiter.limit("5/minute")
async def verify_otp(request: Request, payload: dict = Body(...)):
    email = payload.get("email")
    otp = payload.get("otp")
    
    applicant = applicant_collection.find_one({"email": email})
    if not applicant or not applicant.get("otpCodeHash"):
        raise HTTPException(status_code=400, detail="No active OTP found. Please request a new code.")

    if datetime.utcnow() > applicant.get("otpExpiresAt", datetime.utcnow()):
        applicant_collection.update_one({"email": email}, {"$unset": {"otpCodeHash": "", "otpExpiresAt": ""}})
        raise HTTPException(status_code=400, detail="OTP has expired. Please request a new code.")

    if not pwd_context.verify(str(otp), applicant["otpCodeHash"]):
        raise HTTPException(status_code=400, detail="Invalid OTP.")

    # Clear OTP
    applicant_collection.update_one({"email": email}, {"$unset": {"otpCodeHash": "", "otpExpiresAt": ""}})

    # Generate Real JWT Token
    import jwt
    import os
    SECRET_KEY = os.getenv("JWT_SECRET")
    
    token = jwt.encode(
        {"id": str(applicant["_id"]), "role": "Applicant"},
        SECRET_KEY,
        algorithm="HS256"
    )

    return {
        "msg": "OTP verified successfully.",
        "token": token,
        "applicant": {"id": str(applicant["_id"]), "email": applicant["email"]}
    }

@router.post("/forgot-password")
@limiter.limit("5/minute")
async def forgot_password(request: Request, payload: dict = Body(...)):
    email = payload.get("email")
    applicant = applicant_collection.find_one({"email": email})
    
    if not applicant:
        raise HTTPException(status_code=404, detail="Email not found.")

    temp_password = ''.join(random.choices(string.ascii_lowercase + string.digits, k=8))
    hashed_temp = pwd_context.hash(temp_password)
    
    applicant_collection.update_one({"email": email}, {"$set": {"password": hashed_temp}})

    sender = os.getenv("GMAIL_USER")
    mail_pass = os.getenv("GMAIL_PASS")
    
    if sender and mail_pass:
        try:
            msg = MIMEMultipart()
            msg['From'] = f"Office of Admissions <{sender}>"
            msg['To'] = email
            msg['Subject'] = "Your Temporary Password"
            body = f"Your temporary password is: {temp_password}\n\nPlease log in and change this immediately."
            msg.attach(MIMEText(body, 'plain'))
            
            with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
                server.login(sender, mail_pass)
                server.send_message(msg)
        except Exception as e:
            print("Failed to send Temp Password email:", e)

    return {"msg": "A temporary password has been sent to your email."}

@router.post("/type")
async def set_applicant_type(payload: dict = Body(...), user: dict = Depends(applicant_only)):
    settings = settings_collection.find_one({"institute": "Admission"})
    if settings and settings.get("admissionStatus") in ["Closed", False]:
        raise HTTPException(status_code=403, detail="The admission portal is currently closed.")

    applicant_type = payload.get("applicantType", "").strip().lower()
    normalized = None

    if applicant_type in ["senior high school graduate", "shs graduate"]:
        normalized = "SHS Graduate"
    elif applicant_type == "als":
        normalized = "ALS Graduate"
    elif applicant_type == "returnee":
        normalized = "Returnee"
    elif applicant_type == "transferee":
        normalized = "Transferee"

    if not normalized:
        raise HTTPException(status_code=400, detail="Invalid applicant type")

    applicant_collection.update_one(
        {"_id": ObjectId(user["id"])}, 
        {"$set": {"applicantType": normalized}}
    )
    return {"msg": "Applicant type saved successfully", "applicantType": normalized}

# ==========================================
# INTERVIEW SCHEDULING (SLOTS)
# ==========================================

@router.get("/slots")
async def get_interview_slots(year: str = None, month: str = None, user: dict = Depends(applicant_only)):
    slots_collection = db["slots"]
    
    # Only fetch active slots
    query = {"isActive": True}
    
    # Filter by year and month if provided by the React calendar
    if year and month:
        # Ensures month is 2 digits (e.g., "7" becomes "07") to match "YYYY-MM-DD" format
        month_str = str(month).zfill(2) 
        query["date"] = {"$regex": f"^{year}-{month_str}"}
        
    slots = []
    for slot in slots_collection.find(query):
        slot["_id"] = str(slot["_id"])
        slots.append(slot)
        
    return slots

# ==========================================
# DOCUMENT DELETION & SLOT DECISIONS
# ==========================================

@router.delete("/document")
async def delete_document(
    payload: dict = Body(...),
    user: dict = Depends(applicant_only)
):
    settings = settings_collection.find_one({"institute": "Admission"})
    if settings and settings.get("admissionStatus") in ["Closed", False]:
        raise HTTPException(status_code=403, detail="The admission portal is currently closed. You are in read-only mode.")

    applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found")

    if applicant.get("isSubmitted"):
        raise HTTPException(status_code=403, detail="Application already submitted. Editing is disabled.")

    path_to_delete = payload.get("path")
    if not path_to_delete:
        raise HTTPException(status_code=400, detail="Document path required")

    applicant_collection.update_one(
        {"_id": ObjectId(user["id"])},
        {"$pull": {"documents": {"path": path_to_delete}}}
    )
    
    return {"msg": "Document deleted successfully"}

@router.post("/admission-decision")
async def admission_decision(payload: AdmissionDecisionPayload = Body(...), user: dict = Depends(applicant_only)):
    payload_dict = payload.model_dump()
    from routes.pre_admission.admin import get_next_student_number, get_auto_section, get_applicant_course, get_applicant_school_year
    
    decision = "Accepted" if payload_dict.get("isAccepted") else "Declined"

    applicant = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found.")

    admission_status = (applicant.get("admissionStatus") or "").lower()
    slot_status = (applicant.get("slotStatus") or "Pending").lower()

    if slot_status == "admitted" and decision == "Accepted":
        return {"msg": "Offer already accepted.", "decision": decision, "applicantId": applicant.get("applicantId", "")}

    if admission_status != "confirmed" or slot_status != "pending":
        raise HTTPException(status_code=400, detail="Applicant must be accepted by admin before confirming the slot.")

    update_fields = {"slotStatus": "Admitted" if decision == "Accepted" else "Forfeited"}

    if decision == "Accepted":
        # Check hardcopy / slot acceptance deadline
        submission_deadline = applicant.get("hardcopySubmissionDeadline") or applicant.get("slotAcceptanceDeadline")
        if not submission_deadline:
            sys_settings = settings_collection.find_one({})
            if sys_settings:
                submission_deadline = sys_settings.get("slotAcceptanceDeadline")
        if submission_deadline:
            try:
                PH_TZ = timezone(timedelta(hours=8))
                deadline_str = str(submission_deadline).strip()
                if len(deadline_str) == 10:
                    deadline_dt = datetime.strptime(deadline_str, "%Y-%m-%d").replace(tzinfo=PH_TZ) + timedelta(days=1, seconds=-1)
                else:
                    deadline_dt = datetime.fromisoformat(deadline_str.replace("Z", "+00:00"))
                    if deadline_dt.tzinfo is None:
                        deadline_dt = deadline_dt.replace(tzinfo=PH_TZ)

                if datetime.now(PH_TZ) > deadline_dt:
                    raise HTTPException(
                        status_code=400,
                        detail="The deadline to submit physical requirements and secure this slot has expired."
                    )
            except HTTPException:
                raise
            except Exception as e:
                print(f"Error checking submission deadline: {e}")

        update_fields["admissionStatus"] = "Admitted"
        update_fields["admissionRemarks"] = "Accepted"
        current_app_id = applicant.get("applicantId", "")
        if not current_app_id or current_app_id.startswith("APP-"):
            current_year = datetime.now().year
            new_student_number = get_next_student_number(current_year)
            update_fields["applicantId"] = new_student_number
        elif not current_app_id.startswith("A-"):
            update_fields["applicantId"] = f"A-{current_app_id}"
        if not applicant.get("section"):
            course = get_applicant_course(applicant)
            sy = get_applicant_school_year(applicant)
            update_fields["section"] = get_auto_section(course, sy)

    elif decision == "Declined":
        update_fields["admissionStatus"] = "Forfeit"
        update_fields["applicantId"] = "Forfeit"
        old_email = applicant.get("email", "")
        if old_email:
            user_collection.update_one(
                {"email": old_email},
                {"$set": {"status": "Forfeit", "role": "Forfeit"}}
            )

    applicant_collection.update_one(
        {"_id": ObjectId(user["id"])},
        {"$set": update_fields}
    )
    
    updated = applicant_collection.find_one({"_id": ObjectId(user["id"])})
    new_id = updated.get("applicantId", "") if updated else ""
    
    return {"msg": f"Admission offer {decision.lower()} successfully.", "decision": decision, "applicantId": new_id}

@router.post("/accept-offer-public")
@limiter.limit("10/minute")
async def accept_offer_public(request: Request, payload: AcceptOfferPayload = Body(...)):
    """
    IDOR Mitigation via UUIDv4 Tracking Slug / Authentication.
    Applicants can accept their offer via their secure UUIDv4 tracking_slug (sent in email)
    or via authenticated session token. Raw ObjectIds or sequential integers are strictly rejected.
    """
    from routes.pre_admission.admin import get_next_student_number, get_auto_section, get_applicant_course, get_applicant_school_year

    applicant = None
    target_slug = payload.tracking_slug or payload.slug or payload.id

    # 1. Check for authenticated applicant session first
    auth_header = request.headers.get("Authorization", "")
    token_str = auth_header.split("Bearer ")[-1] if "Bearer " in auth_header else ""
    if token_str:
        try:
            token_data = jwt.decode(token_str, SECRET_KEY, algorithms=["HS256"])
            if token_data.get("role") == "Applicant" and token_data.get("id"):
                applicant = applicant_collection.find_one({"_id": ObjectId(token_data["id"])})
        except Exception:
            pass

    # 2. If not authenticated via token, resolve strictly via tracking_slug (UUIDv4)
    if not applicant:
        if not target_slug:
            raise HTTPException(status_code=400, detail="Missing secure tracking slug or authentication.")
            
        target_slug = str(target_slug).strip()
        try:
            uuid.UUID(target_slug)
        except (ValueError, AttributeError):
            raise HTTPException(
                status_code=400, 
                detail="Invalid tracking reference format. Raw database IDs or sequential numbers are not permitted."
            )
        
        applicant = applicant_collection.find_one({"tracking_slug": target_slug})

    if not applicant:
        raise HTTPException(status_code=404, detail="Applicant not found.")

    applicant_id = str(applicant["_id"])
    admission_status = (applicant.get("admissionStatus") or "").lower()
    slot_status = (applicant.get("slotStatus") or "Pending").lower()

    if slot_status == "admitted" or admission_status == "admitted":
        return {
            "msg": "Offer already accepted.", 
            "applicantId": applicant.get("applicantId", ""),
            "tracking_slug": applicant.get("tracking_slug")
        }

    if slot_status in ("forfeit", "forfeited") or admission_status in ("forfeit", "forfeited"):
        raise HTTPException(status_code=400, detail="This slot has been forfeited and cannot be accepted.")

    eligible = (
        (admission_status == "confirmed" and slot_status == "pending") or
        (admission_status == "passed")
    )
    if not eligible:
        raise HTTPException(status_code=400, detail="This slot is not available for acceptance at this time.")

    # Check hardcopy / slot acceptance deadline
    submission_deadline = applicant.get("hardcopySubmissionDeadline") or applicant.get("slotAcceptanceDeadline")
    if not submission_deadline:
        sys_settings = settings_collection.find_one({})
        if sys_settings:
            submission_deadline = sys_settings.get("slotAcceptanceDeadline")
    if submission_deadline:
        try:
            PH_TZ = timezone(timedelta(hours=8))
            deadline_str = str(submission_deadline).strip()
            if len(deadline_str) == 10:
                deadline_dt = datetime.strptime(deadline_str, "%Y-%m-%d").replace(tzinfo=PH_TZ) + timedelta(days=1, seconds=-1)
            else:
                deadline_dt = datetime.fromisoformat(deadline_str.replace("Z", "+00:00"))
                if deadline_dt.tzinfo is None:
                    deadline_dt = deadline_dt.replace(tzinfo=PH_TZ)

            if datetime.now(PH_TZ) > deadline_dt:
                raise HTTPException(
                    status_code=400,
                    detail="The deadline to submit physical requirements and secure this slot has expired."
                )
        except HTTPException:
            raise
        except Exception as e:
            print(f"Error checking submission deadline: {e}")

    update_fields = {
        "slotStatus": "Admitted",
        "admissionStatus": "Admitted",
        "admissionRemarks": "Accepted",
        "updatedAt": datetime.utcnow()
    }

    current_app_id = applicant.get("applicantId", "")
    if not current_app_id or current_app_id.startswith("APP-"):
        current_year = datetime.now().year
        new_student_number = get_next_student_number(current_year)
        update_fields["applicantId"] = new_student_number
    elif not current_app_id.startswith("A-"):
        update_fields["applicantId"] = f"A-{current_app_id}"
    if not applicant.get("section"):
        course = get_applicant_course(applicant)
        sy = get_applicant_school_year(applicant)
        update_fields["section"] = get_auto_section(course, sy)

    applicant_collection.update_one(
        {"_id": ObjectId(applicant_id)},
        {"$set": update_fields}
    )

    updated = applicant_collection.find_one({"_id": ObjectId(applicant_id)})
    new_id = updated.get("applicantId", "") if updated else ""

    return {
        "msg": "Admission offer accepted successfully.", 
        "applicantId": new_id,
        "tracking_slug": updated.get("tracking_slug")
    }
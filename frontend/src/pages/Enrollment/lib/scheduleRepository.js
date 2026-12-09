import {
  schedulePreviewTag,
  scheduleStatistics,
  scheduleStatus,
} from "../data/scheduleMockData";
import api from "./axios";

function formatSectionOption(section) {
  const year = String(section?.year ?? "").trim();
  const sectionName = String(section?.section ?? "").trim();
  return year && sectionName ? `${year}${sectionName}` : "";
}

function sortSectionOptions(left, right) {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

export function formatSemester(value) {
  const semester = String(value ?? "").trim();
  if (!semester) return "";
  const lower = semester.toLowerCase();
  if (["1", "1st", "first", "first semester", "1st sem", "1st semester"].includes(lower)) {
    return "1st Semester";
  }
  if (["2", "2nd", "second", "second semester", "2nd sem", "2nd semester"].includes(lower)) {
    return "2nd Semester";
  }
  return lower.includes("semester") || lower.includes("summer") ? semester : `${semester} Semester`;
}

export function formatAcademicYear(value) {
  const academicYear = String(value ?? "").trim();
  return academicYear.replace(/\s*-\s*/g, " - ");
}

export function formatAcademicTermSchoolYear(term) {
  if (!term || typeof term !== "object") return "";

  const rawAcademicYear = String(term.academicYear || term.schoolYear || "")
    .trim()
    .replace(/\s+(?:1st|2nd|first|second)\s+semester$/i, "")
    .replace(/\s+summer(?:\s+term)?$/i, "")
    .replace(/\s*-\s*/g, "-")
    .trim();
  const rawSemester = term.semester || term.activeSemesterShort || term.semesterShort || "";
  const formattedSemester = formatSemester(rawSemester);

  return [rawAcademicYear, formattedSemester].filter(Boolean).join(" ");
}

export function normalizeActiveAcademicTerm(data) {
  if (!data || typeof data !== "object") {
    return { semester: "", schoolYear: "" };
  }

  const rawSemester = data.semester || data.activeSemesterShort || data.semesterShort || "";
  const rawSchoolYear = data.academicYear || data.schoolYear || "";

  return {
    semester: formatSemester(rawSemester),
    schoolYear: formatAcademicYear(rawSchoolYear),
  };
}

export async function fetchActiveAcademicTerm() {
  try {
    const settingsUrl = import.meta.env.VITE_PRE_ADVISING_API_URL
      ? `${import.meta.env.VITE_PRE_ADVISING_API_URL.replace(/\/$/, "")}/settings`
      : "/pre-advising/settings";
    const response = await api.get(settingsUrl);
    return normalizeActiveAcademicTerm(response?.data);
  } catch (err) {
    console.warn("Failed to fetch active academic term:", err);
    return { semester: "", schoolYear: "" };
  }
}

function formatTime(minutes) {
  const numericMinutes = Number(minutes);
  if (!Number.isFinite(numericMinutes)) return "";

  const hours = Math.floor(numericMinutes / 60) % 24;
  const minuteValue = numericMinutes % 60;
  const suffix = hours >= 12 ? "PM" : "AM";
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minuteValue).padStart(2, "0")} ${suffix}`;
}

function getScheduleSection(schedule, classEntry) {
  const sectionName = String(schedule?.section ?? "").trim() || String(classEntry?.sectionName ?? "").match(/[0-9]+[A-Za-z]+$/)?.[0] || "";
  const year = String(schedule?.year ?? "").trim();
  if (year && sectionName && !sectionName.startsWith(year)) return `${year}${sectionName}`;
  return sectionName;
}

function normalizeSubjectCode(value) {
  return String(value ?? "").trim().toUpperCase();
}

function buildSubjectCatalog(curricula) {
  const catalog = new Map();

  (Array.isArray(curricula) ? curricula : []).forEach((curriculum) => {
    const subjects = Array.isArray(curriculum?.subjects)
      ? curriculum.subjects
      : Array.isArray(curriculum?.semesters)
        ? curriculum.semesters.flatMap((semester) => (Array.isArray(semester?.subjects) ? semester.subjects : []))
        : [];

    subjects.forEach((subject) => {
      const code = normalizeSubjectCode(subject?.subject_code ?? subject?.subjectCode ?? subject?.code);
      if (!code) return;

      if (!catalog.has(code)) {
        catalog.set(code, {
          title: String(subject?.title ?? subject?.subject_title ?? "").trim(),
          units: Number(subject?.units ?? 0),
        });
      }
    });
  });

  return catalog;
}

function normalizeScheduleRows(schedules, subjectCatalog = new Map()) {
  return schedules.flatMap((schedule) =>
    (Array.isArray(schedule?.classes) ? schedule.classes : []).map((classEntry, index) => {
      const subjectCode = String(classEntry?.subjectCode ?? classEntry?.subject_code ?? "").trim();
      const catalogEntry = subjectCatalog.get(normalizeSubjectCode(subjectCode));

      return {
        id: `${schedule._id ?? "schedule"}-${index}`,
        scheduleId: String(schedule._id ?? ""),
        classIndex: index,
        section: getScheduleSection(schedule, classEntry),
        semester: formatSemester(schedule.semester),
        schoolYear: formatAcademicYear(schedule.academicYear ?? schedule.academic_year),
        subjectCode,
        subjectTitle: classEntry.subjectTitle ?? classEntry.subjectName ?? catalogEntry?.title ?? "",
        units: Number(classEntry.units ?? catalogEntry?.units ?? 0),
        days: Array.isArray(classEntry.days)
          ? classEntry.days.filter(Boolean)
          : classEntry.day
            ? [classEntry.day]
            : [],
        timeStart: formatTime(classEntry.startTime),
        timeEnd: formatTime(classEntry.endTime),
        room: classEntry.roomName ?? classEntry.roomId ?? "",
        instructor: classEntry.profName ?? classEntry.profId ?? "",
        instructorRole: "Instructor",
        updatedAt: schedule.updated_at ?? schedule.updatedAt ?? null,
        generatedAt: schedule.generated_at ?? null,
      };
    })
  );
}

function normalizeScheduleRequestRows(request, subjectCatalog = new Map()) {
  const schedule = request?.schedule ?? {};
  return (Array.isArray(schedule?.classes) ? schedule.classes : []).map((classEntry, index) => {
    const subjectCode = String(classEntry?.subjectCode ?? classEntry?.subject_code ?? "").trim();
    const catalogEntry = subjectCatalog.get(normalizeSubjectCode(subjectCode));

    return {
      id: `request-${request._id ?? "request"}-${index}`,
      scheduleId: String(request?.scheduleId ?? ""),
      classIndex: index,
      section: getScheduleSection(schedule, classEntry),
      semester: formatSemester(schedule.semester),
      schoolYear: formatAcademicYear(schedule.academicYear ?? schedule.academic_year),
      subjectCode,
      subjectTitle: classEntry.subjectTitle ?? classEntry.subjectName ?? catalogEntry?.title ?? "",
      units: Number(classEntry.units ?? catalogEntry?.units ?? 0),
      days: Array.isArray(classEntry.days)
        ? classEntry.days.filter(Boolean)
        : classEntry.day
          ? [classEntry.day]
          : [],
      timeStart: formatTime(classEntry.startTime),
      timeEnd: formatTime(classEntry.endTime),
      room: classEntry.roomName ?? classEntry.roomId ?? "",
      instructor: classEntry.profName ?? classEntry.profId ?? "",
      instructorRole: "Instructor",
      updatedAt: request?.updated_at ?? request?.updatedAt ?? null,
      generatedAt: schedule?.generated_at ?? null,
    };
  });
}

export function findPendingRequestForSection(requests, sectionKey, subjectCatalog = new Map()) {
  if (!sectionKey) return null;

  const matching = (Array.isArray(requests) ? requests : []).filter((req) => {
    if (req?.status !== "pending") return false;
    const reqSection = `${String(req?.year ?? "").trim()}${String(req?.section ?? "").trim()}`;
    return reqSection === sectionKey;
  });

  if (matching.length === 0) return null;

  matching.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const latest = matching[0];
  const rows = normalizeScheduleRequestRows(latest, subjectCatalog);
  return { request: latest, rows };
}

export async function fetchScheduleConflicts() {
  const response = await api.get("/schedules/conflicts");
  return response.data;
}

export async function fetchSchedulePageData() {
  const [sectionsResponse, schedulesResponse, conflictsResponse, curriculaResponse, activeTerm] = await Promise.all([
    api.get("/sections"),
    api.get("/schedules"),
    api.get("/schedules/conflicts").catch((err) => {
      console.warn("Failed to fetch conflicts:", err);
      return { data: null };
    }),
    api.get("/curriculum").catch((err) => {
      console.warn("Failed to fetch curriculum:", err);
      return { data: [] };
    }),
    fetchActiveAcademicTerm(),
  ]);
  const sections = Array.isArray(sectionsResponse.data) ? sectionsResponse.data : [];
  const schedules = Array.isArray(schedulesResponse.data) ? schedulesResponse.data : [];
  const curricula = Array.isArray(curriculaResponse?.data) ? curriculaResponse.data : [];
  const sectionOptions = [...new Set(sections.map(formatSectionOption).filter(Boolean))].sort(sortSectionOptions);
  const subjectCatalog = buildSubjectCatalog(curricula);
  const rows = normalizeScheduleRows(schedules, subjectCatalog);
  const scheduleSemesters = [
    ...new Set([
      ...rows.map((row) => row.semester).filter(Boolean),
      ...(activeTerm?.semester ? [activeTerm.semester] : []),
    ]),
  ].sort(sortSectionOptions);
  const scheduleSchoolYears = [
    ...new Set([
      ...rows.map((row) => row.schoolYear).filter(Boolean),
      ...(activeTerm?.schoolYear ? [activeTerm.schoolYear] : []),
    ]),
  ].sort(sortSectionOptions);
  const conflictReport = conflictsResponse?.data ?? null;

  return {
    rows,
    activeTerm,
    filters: {
      sections: sectionOptions,
      semesters: scheduleSemesters,
      schoolYears: scheduleSchoolYears,
    },
    statistics: scheduleStatistics,
    status: conflictReport?.status ?? scheduleStatus,
    conflicts: conflictReport?.conflicts ?? [],
    hasConflicts: Boolean(conflictReport?.hasConflicts),
    preview: schedulePreviewTag,
  };
}

function parseMeridiemTimeToMinutes(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;

  const match = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (Number.isNaN(hours) || Number.isNaN(minutes) || hours < 1 || hours > 12 || minutes < 0 || minutes > 60) {
    return null;
  }

  const meridiem = match[3].toUpperCase();
  const normalizedHours = hours % 12;
  const twentyFourHour = meridiem === "PM" ? normalizedHours + 12 : normalizedHours;
  return twentyFourHour * 60 + minutes;
}

function normalizeDayList(days) {
  return Array.isArray(days)
    ? [...new Set(days.map((day) => String(day ?? "").trim()).filter(Boolean))]
    : [];
}

function mapRowChangesToApiFields(changes) {
  const payload = {};

  if (Object.prototype.hasOwnProperty.call(changes, "days")) {
    const normalizedDays = normalizeDayList(changes.days);
    payload.day = normalizedDays[0] ?? "";
  }

  if (Object.prototype.hasOwnProperty.call(changes, "timeStart")) {
    const minutes = parseMeridiemTimeToMinutes(changes.timeStart);
    if (minutes !== null) payload.startTime = minutes;
  }

  if (Object.prototype.hasOwnProperty.call(changes, "timeEnd")) {
    const minutes = parseMeridiemTimeToMinutes(changes.timeEnd);
    if (minutes !== null) payload.endTime = minutes;
  }

  if (Object.prototype.hasOwnProperty.call(changes, "room")) {
    payload.roomName = String(changes.room ?? "").trim();
  }

  if (Object.prototype.hasOwnProperty.call(changes, "instructor")) {
    payload.profName = String(changes.instructor ?? "").trim();
  }

  return payload;
}


export async function saveScheduleTableChanges({ scheduleId, rowChanges }) {
  if (!scheduleId) {
    throw new Error("Missing schedule id for table save.");
  }

  const updates = (Array.isArray(rowChanges) ? rowChanges : [])
    .map((entry) => {
      const mappedChanges = mapRowChangesToApiFields(entry?.changes ?? {});
      return {
        classIndex: entry?.classIndex,
        changes: mappedChanges,
      };
    })
    .filter((entry) => Number.isInteger(entry.classIndex) && entry.classIndex >= 0 && Object.keys(entry.changes).length > 0);

  if (updates.length === 0) {
    return { skipped: true };
  }

  const response = await api.patch(`/schedules/${scheduleId}/classes`, {
    updates,
  });
  return response.data;
}

export async function createScheduleRequest({ scheduleId, rowChanges, baseSchedule }) {
  if (!scheduleId) {
    throw new Error("Missing schedule id for schedule request.");
  }

  const mappedUpdates = (Array.isArray(rowChanges) ? rowChanges : [])
    .map((entry) => {
      const mappedChanges = mapRowChangesToApiFields(entry?.changes ?? {});
      return {
        classIndex: entry?.classIndex,
        changes: mappedChanges,
      };
    })
    .filter((entry) =>
      Number.isInteger(entry.classIndex) &&
      entry.classIndex >= 0 &&
      Object.keys(entry.changes).length > 0
    );

  if (mappedUpdates.length === 0) {
    return { skipped: true };
  }

  // Use the provided base schedule (e.g. from a pending request) to avoid
  // losing previously-saved edits. Fall back to fetching the original schedule.
  let base = baseSchedule;
  if (!base || !Array.isArray(base?.classes)) {
    const originalScheduleRes = await api.get(`/schedules/${scheduleId}`);
    base = originalScheduleRes.data;
  }

  if (!base || !Array.isArray(base.classes)) {
    throw new Error("Schedule not found or has no classes.");
  }

  // Build a shallow copy of the schedule with updated classes
  const updatedSchedule = {
    ...base,
    classes: base.classes.map((classEntry, index) => {
      const updateEntry = mappedUpdates.find((u) => u.classIndex === index);
      if (!updateEntry) return { ...classEntry };
      return { ...classEntry, ...updateEntry.changes };
    }),
  };

  // POST the modified schedule copy as a new request with status "pending"
  const response = await api.post("/schedules/schedulerequests", {
    scheduleId,
    schedule: updatedSchedule,
    status: "pending",
  });

  return response.data;
}

export async function fetchScheduleRequests() {
  const response = await api.get("/schedules/schedulerequests");
  const data = Array.isArray(response.data) ? response.data : [];
  return data;
}

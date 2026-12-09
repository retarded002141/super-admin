import * as XLSX from "xlsx";

function parsePrerequisites(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  return raw.split(/[;,/]/).map((entry) => entry.trim()).filter(Boolean);
}

function formatPrerequisites(value) {
  return Array.isArray(value) ? value.filter(Boolean).join("/") : String(value ?? "").trim();
}

/**
 * Convert nested JSON to curriculum template CSV format.
 */
export function jsonToCsv(data) {
  if (!data || !Array.isArray(data) || data.length === 0) {
    throw new Error("Invalid curriculum data format");
  }

  const rows = buildSplitTemplateRows(data[0] || {});
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\n");
}

/**
 * Convert nested JSON to template XLSX (returns Blob).
 */
export function jsonToXlsxBlob(data) {
  if (!data) {
    throw new Error("Invalid curriculum data format");
  }

  const items = Array.isArray(data) ? data : [data];
  if (items.length === 0) {
    throw new Error("No curriculum data to export");
  }

  const workbook = XLSX.utils.book_new();

  // Handle array of multiple year curriculum objects or single year object
  const yearOrder = ["1st", "2nd", "3rd", "4th"];
  const yearMap = new Map();

  items.forEach((item) => {
    const rawYear = item?.year || item?.data?.year;
    const normYear = toYearKey(rawYear);
    const docData = item?.data || item;
    if (docData && (Array.isArray(docData.semesters) || Array.isArray(docData.subjects))) {
      yearMap.set(normYear || "1st", docData);
    }
  });

  if (yearMap.size === 0 && items[0]) {
    yearMap.set("1st", items[0].data || items[0]);
  }

  // Sort sheets by 1st_sem, 2nd_sem, 3rd_sem, 4th_sem
  const keysToExport = yearOrder.filter((y) => yearMap.has(y));
  if (keysToExport.length === 0) {
    keysToExport.push(...Array.from(yearMap.keys()));
  }

  keysToExport.forEach((yKey) => {
    const doc = yearMap.get(yKey);
    const rows = buildSplitTemplateRows({ ...doc, year: yKey });
    const sheetName = `${yKey}_sem`;
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  });

  const arrayBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  return new Blob([arrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function toYearKey(raw) {
  const str = String(raw || "").trim().toLowerCase();
  if (str.includes("1st") || str.includes("1") || str.includes("first")) return "1st";
  if (str.includes("2nd") || str.includes("2") || str.includes("second")) return "2nd";
  if (str.includes("3rd") || str.includes("3") || str.includes("third")) return "3rd";
  if (str.includes("4th") || str.includes("4") || str.includes("fourth")) return "4th";
  return null;
}

/**
 * Convert template XLSX file content (ArrayBuffer) to nested JSON array of year data.
 */
export function xlsxToJson(fileBuffer) {
  const workbook = XLSX.read(fileBuffer, { type: "array" });
  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error("XLSX file is empty");
  }

  const detectYear = (sheetName, firstCell, index) => {
    const sName = String(sheetName || "").trim().toLowerCase();
    const fCell = String(firstCell || "").trim().toLowerCase();

    if (sName.includes("1st") || sName.includes("1") || fCell.includes("first")) return "1st";
    if (sName.includes("2nd") || sName.includes("2") || fCell.includes("second")) return "2nd";
    if (sName.includes("3rd") || sName.includes("3") || fCell.includes("third")) return "3rd";
    if (sName.includes("4th") || sName.includes("4") || fCell.includes("fourth")) return "4th";

    const defaultYears = ["1st", "2nd", "3rd", "4th"];
    return defaultYears[index] || "1st";
  };

  const curriculaList = [];

  for (let i = 0; i < workbook.SheetNames.length; i++) {
    const sheetName = workbook.SheetNames[i];
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      defval: "",
      blankrows: false,
    });

    if (!rows || !rows.length) continue;

    const detectedYear = detectYear(sheetName, rows[0]?.[0], i);
    const splitTemplateParsed = parseSplitTemplateRows(rows);
    const templateParsed = splitTemplateParsed || parseTemplateCsv(rows);

    if (templateParsed) {
      curriculaList.push({
        year: detectedYear,
        data: {
          ...templateParsed,
          year: detectedYear,
        },
      });
    }
  }

  if (!curriculaList.length) {
    throw new Error("Unsupported XLSX format or no valid curriculum data found");
  }

  return curriculaList;
}

function buildSplitTemplateRows(doc) {
  const yearLabel = toYearLabel(doc?.year);
  const semesters = Array.isArray(doc?.semesters) ? doc.semesters : [];
  const first = Array.isArray(semesters[0]?.subjects) ? semesters[0].subjects : [];
  const second = Array.isArray(semesters[1]?.subjects) ? semesters[1].subjects : [];
  const maxRows = Math.max(first.length, second.length);

  const rows = [
    [yearLabel, "", "", "", "", "", "", "", "", "", "", "", "", ""],
    ["FIRST SEMESTER", "", "", "", "", "", "", "SECOND SEMESTER", "", "", "", "", "", ""],
    ["", "Code", "Title", "Lec", "Lab", "Units", "Hours", "", "Code", "Title", "Lec", "Lab", "Units", "Hours"],
  ];

  let lec1 = 0, lab1 = 0, units1 = 0, hours1 = 0;
  let lec2 = 0, lab2 = 0, units2 = 0, hours2 = 0;

  for (let i = 0; i < maxRows; i++) {
    const left = first[i] || null;
    const right = second[i] || null;

    const leftLec = Number(left?.lecture ?? 0);
    const leftLab = Number(left?.laboratory ?? 0);
    const leftUnits = Number(left?.units ?? 0);
    const leftHours = leftLec + leftLab;

    const rightLec = Number(right?.lecture ?? 0);
    const rightLab = Number(right?.laboratory ?? 0);
    const rightUnits = Number(right?.units ?? 0);
    const rightHours = rightLec + rightLab;

    if (left) {
      lec1 += Number.isFinite(leftLec) ? leftLec : 0;
      lab1 += Number.isFinite(leftLab) ? leftLab : 0;
      units1 += Number.isFinite(leftUnits) ? leftUnits : 0;
      hours1 += Number.isFinite(leftHours) ? leftHours : 0;
    }

    if (right) {
      lec2 += Number.isFinite(rightLec) ? rightLec : 0;
      lab2 += Number.isFinite(rightLab) ? rightLab : 0;
      units2 += Number.isFinite(rightUnits) ? rightUnits : 0;
      hours2 += Number.isFinite(rightHours) ? rightHours : 0;
    }

    rows.push([
      left ? "_______" : "",
      left?.subject_code ?? left?.code ?? "",
      left?.title ?? "",
      left ? leftLec : "",
      left ? leftLab : "",
      left ? leftUnits : "",
      left ? leftHours : "",
      "",
      right ? "_______" : "",
      right?.subject_code ?? right?.code ?? "",
      right?.title ?? "",
      right ? rightLec : "",
      right ? rightLab : "",
      right ? rightUnits : "",
      right ? rightHours : "",
    ]);
  }

  rows.push(["", "", "", lec1, lab1, units1, hours1, "", "", "", "", lec2, lab2, units2, hours2]);
  return rows;
}

function parseSplitTemplateRows(rows) {
  if (!Array.isArray(rows) || rows.length < 4) {
    return null;
  }

  const normalize = (value) => String(value ?? "").trim().toLowerCase();

  const findSemesterHeader = () => {
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex] || [];
      let firstIdx = -1;
      let secondIdx = -1;

      for (let col = 0; col < row.length; col++) {
        const cell = normalize(row[col]);
        if (cell === "first semester") {
          firstIdx = col;
        }
        if (cell === "second semester") {
          secondIdx = col;
        }
      }

      if (firstIdx >= 0 && secondIdx >= 0) {
        return { rowIndex, firstIdx, secondIdx };
      }
    }
    return null;
  };

  const semesterHeader = findSemesterHeader();
  const semesterHeaderRow = semesterHeader?.rowIndex ?? -1;

  if (semesterHeaderRow < 0) {
    return null;
  }

  const columnsRowIndex = semesterHeaderRow + 1;
  const columnsRow = rows[columnsRowIndex] || [];

  const findCodeColumn = (startIndex, endIndex) => {
    for (let col = startIndex; col <= endIndex; col++) {
      const cell = normalize(columnsRow[col]);
      if (cell === "code" || cell === "subject code") {
        return col;
      }
    }
    return -1;
  };

  const findColumn = (startIndex, endIndex, names) => {
    for (let col = startIndex; col <= endIndex; col++) {
      if (names.includes(normalize(columnsRow[col]))) return col;
    }
    return -1;
  };

  const leftScanStart = Math.max(0, semesterHeader.firstIdx - 1);
  const leftScanEnd = Math.max(leftScanStart, semesterHeader.secondIdx - 1);
  const rightScanStart = Math.max(semesterHeader.secondIdx - 1, semesterHeader.secondIdx);
  const rightScanEnd = Math.max(rightScanStart, columnsRow.length - 1);

  const leftCodeCol = findCodeColumn(leftScanStart, leftScanEnd);
  const rightCodeCol = findCodeColumn(rightScanStart, rightScanEnd);

  if (leftCodeCol < 0 || rightCodeCol < 0) {
    return null;
  }

  const leftBlockEnd = Math.max(leftCodeCol, rightCodeCol - 1);
  const rightBlockEnd = columnsRow.length - 1;
  const getColumns = (codeCol, blockEnd) => ({
    code: codeCol,
    title: findColumn(codeCol, blockEnd, ["title"]),
    lecture: findColumn(codeCol, blockEnd, ["lec", "lecture"]),
    laboratory: findColumn(codeCol, blockEnd, ["lab", "laboratory"]),
    units: findColumn(codeCol, blockEnd, ["units", "unit"]),
    prerequisites: findColumn(codeCol, blockEnd, ["pre-requisite", "pre requisite", "prerequisite", "prerequisites"]),
  });
  const leftColumns = getColumns(leftCodeCol, leftBlockEnd);
  const rightColumns = getColumns(rightCodeCol, rightBlockEnd);

  const parseNumber = (value) => {
    const num = Number(String(value ?? "").trim());
    return Number.isFinite(num) ? num : 0;
  };

  const firstSubjects = [];
  const secondSubjects = [];

  for (let i = columnsRowIndex + 1; i < rows.length; i++) {
    const row = rows[i] || [];

    const leftCode = String(row[leftCodeCol] ?? "").trim();
    const leftTitle = String(row[leftColumns.title] ?? "").trim();
    const rightCode = String(row[rightColumns.code] ?? "").trim();
    const rightTitle = String(row[rightColumns.title] ?? "").trim();

    const extractPrereqs = (title, existing) => {
      if (Array.isArray(existing) && existing.length > 0) return existing;
      const match = String(title || "").match(/\(pre:\s*([^)]+)\)/i);
      if (match && match[1]) {
        return match[1].split(/[;,/]/).map((s) => s.trim()).filter(Boolean);
      }
      return [];
    };

    if ((leftCode || leftTitle) && leftCode.toLowerCase() !== "total") {
      const parsedPrereqs = parsePrerequisites(row[leftColumns.prerequisites]);
      firstSubjects.push({
        subject_code: leftCode,
        title: leftTitle,
        lecture: parseNumber(row[leftColumns.lecture]),
        laboratory: parseNumber(row[leftColumns.laboratory]),
        units: parseNumber(row[leftColumns.units]),
        prerequisites: extractPrereqs(leftTitle, parsedPrereqs),
      });
    }

    if ((rightCode || rightTitle) && rightCode.toLowerCase() !== "total") {
      const parsedPrereqs = parsePrerequisites(row[rightColumns.prerequisites]);
      secondSubjects.push({
        subject_code: rightCode,
        title: rightTitle,
        lecture: parseNumber(row[rightColumns.lecture]),
        laboratory: parseNumber(row[rightColumns.laboratory]),
        units: parseNumber(row[rightColumns.units]),
        prerequisites: extractPrereqs(rightTitle, parsedPrereqs),
      });
    }
  }

  if (!firstSubjects.length && !secondSubjects.length) {
    return null;
  }

  return {
    semesters: [
      { semester: 1, subjects: firstSubjects },
      { semester: 2, subjects: secondSubjects },
    ],
    subjects: [...firstSubjects, ...secondSubjects],
  };
}

function parseTemplateCsv(rows) {
  const findSemesterRow = (semesterNumber) =>
    rows.findIndex((cols) => {
      const first = String(cols?.[0] ?? "").trim().toLowerCase();
      return first === `semester ${semesterNumber}`;
    });

  const firstSemesterStart = findSemesterRow(1);
  const secondSemesterStart = findSemesterRow(2);

  if (firstSemesterStart < 0 && secondSemesterStart < 0) {
    return null;
  }

  const parsePrerequisite = (value) => {
    const raw = String(value ?? "").trim();
    if (!raw) return [];

    return parsePrerequisites(raw);
  };

  const parseNumber = (value) => {
    const num = Number(String(value ?? "").trim());
    return Number.isFinite(num) ? num : 0;
  };

  const parseSemesterSubjects = (startIdx, endIdx) => {
    if (startIdx < 0) return [];

    let headerIdx = -1;
    for (let i = startIdx + 1; i < endIdx; i++) {
      const row = rows[i] || [];
      const col0 = String(row[0] ?? "").trim().toLowerCase();
      const col1 = String(row[1] ?? "").trim().toLowerCase();
      if (col0 === "subject code" && col1 === "title") {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx < 0) {
      return [];
    }

    const subjects = [];
    for (let i = headerIdx + 1; i < endIdx; i++) {
      const row = rows[i] || [];
      const code = String(row[0] ?? "").trim();
      const title = String(row[1] ?? "").trim();

      if (!code && !title) {
        const lec = String(row[2] ?? "").trim();
        const lab = String(row[3] ?? "").trim();
        const units = String(row[4] ?? "").trim();
        const isTotalsRow = lec || lab || units;
        if (isTotalsRow) {
          continue;
        }
        break;
      }

      subjects.push({
        subject_code: code,
        title,
        lecture: parseNumber(row[2]),
        laboratory: parseNumber(row[3]),
        units: parseNumber(row[4]),
        prerequisites: parsePrerequisite(row[5]),
      });
    }

    return subjects;
  };

  const endOfFirst = secondSemesterStart >= 0 ? secondSemesterStart : rows.length;
  const firstSubjects = parseSemesterSubjects(firstSemesterStart, endOfFirst);
  const secondSubjects = parseSemesterSubjects(secondSemesterStart, rows.length);

  if (!firstSubjects.length && !secondSubjects.length) {
    return null;
  }

  const semesters = [];
  if (firstSubjects.length) {
    semesters.push({ semester: 1, subjects: firstSubjects });
  }
  if (secondSubjects.length) {
    semesters.push({ semester: 2, subjects: secondSubjects });
  }

  return {
    semesters,
    subjects: [...firstSubjects, ...secondSubjects],
  };
}

function toYearLabel(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  const map = {
    "1": "FIRST YEAR",
    "1st": "FIRST YEAR",
    first: "FIRST YEAR",
    "2": "SECOND YEAR",
    "2nd": "SECOND YEAR",
    second: "SECOND YEAR",
    "3": "THIRD YEAR",
    "3rd": "THIRD YEAR",
    third: "THIRD YEAR",
    "4": "FOURTH YEAR",
    "4th": "FOURTH YEAR",
    fourth: "FOURTH YEAR",
  };

  return map[raw] || "CURRICULUM";
}

function escapeCsvCell(value) {
  const stringValue = String(value ?? "");
  if (stringValue.includes(",") || stringValue.includes("\n") || stringValue.includes('"')) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return stringValue;
}

/**
 * Parse a single CSV line respecting quoted values
 */
function parseCsvLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === "," && !inQuotes) {
      result.push(current.trim().replace(/^"|"$/g, "").replace(/""/g, '"'));
      current = "";
    } else {
      current += char;
    }
  }

  result.push(current.trim().replace(/^"|"$/g, "").replace(/""/g, '"'));
  return result;
}

/**
 * Set a nested property in an object using bracket notation path
 */
function setNestedProperty(obj, path, value) {
  const keys = [];
  // Parse path like: semesters[0].subjects[0].title
  const regex = /(\w+)(?:\[(\d+)\])?(?:\.)?/g;
  let match;

  while ((match = regex.exec(path)) !== null) {
    keys.push({ name: match[1], index: match[2] ? parseInt(match[2]) : null });
  }

  let target = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i];

    if (!target[key.name]) {
      target[key.name] = key.index !== null ? [] : {};
    }

    if (key.index !== null) {
      if (!target[key.name][key.index]) {
        target[key.name][key.index] = {};
      }
      target = target[key.name][key.index];
    } else {
      target = target[key.name];
    }
  }

  const lastKey = keys[keys.length - 1];
  if (lastKey.index !== null) {
    if (!target[lastKey.name]) {
      target[lastKey.name] = [];
    }
    target[lastKey.name][lastKey.index] = parseValue(value);
  } else {
    target[lastKey.name] = parseValue(value);
  }
}

/**
 * Parse CSV value to appropriate type
 */
function parseValue(value) {
  if (value === "" || value === null) return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^\d+$/.test(value)) return parseInt(value);
  if (/^\d+\.\d+$/.test(value)) return parseFloat(value);
  return value;
}

/**
 * Download file helper
 */
export function downloadFile(content, filename, type = "text/csv") {
  const blob = new Blob([content], { type });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

export function downloadBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

// Check if a subject grade represents a failed prerequisite or failing mark.
export function isGradeFailed(gradeObj) {
  if (!gradeObj) return false;
  if (gradeObj.isFailed === true) return true;

  const status = String(gradeObj.status || "").trim().toUpperCase();
  if (["FAILED", "FAIL", "DRP", "DROPPED"].includes(status)) return true;

  const num = typeof gradeObj.numericGrade === "number"
    ? gradeObj.numericGrade
    : parseFloat(gradeObj.grade);

  if (!isNaN(num) && (num === 5.0 || num > 3.0)) {
    return true;
  }
  return false;
}

// Format grade for display in curriculum mapping table (e.g. 1.25, 1.50, 5.00, or "--")
export function formatGradeDisplay(gradeObj) {
  if (!gradeObj) return "--";
  if (gradeObj.grade === "Credited" || String(gradeObj.status || "").toUpperCase() === "CREDITED") {
    return "Credited";
  }
  const num = typeof gradeObj.numericGrade === "number"
    ? gradeObj.numericGrade
    : parseFloat(gradeObj.grade);
  if (!isNaN(num) && num > 0) {
    return num.toFixed(2);
  }
  if (gradeObj.grade !== undefined && gradeObj.grade !== null && String(gradeObj.grade).trim() !== "") {
    return String(gradeObj.grade);
  }
  return "--";
}

// Compute GWA for a list of subjects in a semester.
// Returns formatted string like "1.25", or "--" if no valid grades exist.
export function calculateSemesterGwa(subjects, gradesMap = {}) {
  if (!Array.isArray(subjects) || subjects.length === 0) return "--";

  let totalWeightedScore = 0;
  let totalUnits = 0;
  let unweightedSum = 0;
  let validCount = 0;

  subjects.forEach((subject) => {
    const code = String(subject?.subject_code || subject?.code || "").trim().toUpperCase();
    const gradeObj = gradesMap[code];
    if (!gradeObj) return;

    const num = typeof gradeObj.numericGrade === "number"
      ? gradeObj.numericGrade
      : parseFloat(gradeObj.grade);

    if (!isNaN(num) && num > 0) {
      const units = parseFloat(subject?.units ?? subject?.credit_units ?? 0);
      if (units > 0) {
        totalWeightedScore += num * units;
        totalUnits += units;
      }
      unweightedSum += num;
      validCount += 1;
    }
  });

  if (totalUnits > 0) {
    return (totalWeightedScore / totalUnits).toFixed(2);
  }
  if (validCount > 0) {
    return (unweightedSum / validCount).toFixed(2);
  }
  return "--";
}

export function getIrregularStudentSubjectCodes(student) {
  const hasIrregularSubjects =
    Array.isArray(student?.irregularSubjects) && student.irregularSubjects.length > 0;
  const sourceSubjects = hasIrregularSubjects
    ? student.irregularSubjects
    : Array.isArray(student?.subjects)
      ? student.subjects
      : [];

  return new Set(
    sourceSubjects
      .map((subject) => {
        if (typeof subject === "string" || typeof subject === "number") {
          return String(subject).trim().toLowerCase();
        }
        if (subject && typeof subject === "object") {
          return String(
            subject.subjectId ??
              subject.subjectID ??
              subject.subject_code ??
              subject.subjectCode ??
              subject.code ??
              ""
          )
            .trim()
            .toLowerCase();
        }
        return "";
      })
      .filter(Boolean)
  );
}

export function buildIrregularCurriculumSubjects(student, curricula) {
  const subjectIds = getIrregularStudentSubjectCodes(student);
  if (subjectIds.size === 0) return [];

  const seenCodes = new Set();
  return (Array.isArray(curricula) ? curricula : [])
    .flatMap((curriculum) =>
      Array.isArray(curriculum?.subjects)
        ? curriculum.subjects
        : Array.isArray(curriculum?.semesters)
          ? curriculum.semesters.flatMap((semester) =>
              Array.isArray(semester?.subjects) ? semester.subjects : []
            )
          : []
    )
    .filter((subject) => {
      const code = String(subject?.subject_code ?? subject?.code ?? "")
        .trim()
        .toLowerCase();
      if (!code || !subjectIds.has(code) || seenCodes.has(code)) {
        return false;
      }
      seenCodes.add(code);
      return true;
    });
}


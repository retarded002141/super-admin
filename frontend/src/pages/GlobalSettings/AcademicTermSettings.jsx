import React, { useState, useEffect, useMemo } from "react";
import {
  Calendar,
  CalendarCheck,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  RefreshCw,
  BookOpen,
  Layers,
  Check,
  CheckCircle2,
  Lock
} from "lucide-react";
import toast from "react-hot-toast";
import { PRE_ADVISING_API } from "../Pre-advising/services/api";

export default function AcademicTermSettings() {
  const [currentSetting, setCurrentSetting] = useState({
    academicYear: "",
    semester: "",
    semesterShort: "",
    academicYearShort: "",
    activeTermString: "",
    updatedAt: null,
    updatedBy: "Super Admin"
  });

  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  // Start unselected so selecting a year first unlocks semester below
  const [selectedYear, setSelectedYear] = useState("");
  const [customYear, setCustomYear] = useState("");
  const [isCustomYear, setIsCustomYear] = useState(false);
  const [selectedSemester, setSelectedSemester] = useState("");

  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);

  // Dynamically build 5 academic years around the current calendar year (+ Custom = 6 cards)
  const currentCalendarYear = new Date().getFullYear();
  const academicYearOptions = useMemo(() => {
    const years = [];
    for (let offset = -1; offset <= 3; offset++) {
      const start = currentCalendarYear + offset;
      years.push(`${start}-${start + 1}`);
    }
    if (
      currentSetting.academicYear &&
      /^\d{4}-\d{4}$/.test(currentSetting.academicYear) &&
      !years.includes(currentSetting.academicYear)
    ) {
      years[0] = currentSetting.academicYear;
      years.sort();
    }
    return years;
  }, [currentCalendarYear, currentSetting.academicYear]);

  const semesterOptions = [
    {
      id: "1st Semester",
      label: "1st Semester",
      short: "1st",
      desc: "Regular first term of the school year (August – December)",
      badge: "Term 1"
    },
    {
      id: "2nd Semester",
      label: "2nd Semester",
      short: "2nd",
      desc: "Regular second term of the school year (January – May)",
      badge: "Term 2"
    },
    {
      id: "Summer Term",
      label: "Summer Term",
      short: "Summer",
      desc: "Mid-year term (disabled until Enrollment supports Summer)",
      badge: "Unavailable",
      disabled: true
    }
  ];

  const fetchCurrentTerm = async () => {
    setIsLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`${PRE_ADVISING_API}/settings`);
      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const ay = data.academicYear || data.schoolYear || "2026-2027";
      const sem =
        data.semester ||
        (data.activeSemesterShort ? `${data.activeSemesterShort} Semester` : "1st Semester");
      const semShort =
        data.activeSemesterShort ||
        data.semesterShort ||
        (sem.includes("2") ? "2nd" : sem.includes("Sum") ? "Summer" : "1st");
      const ayShort =
        data.academicYearShort ||
        (ay.includes("-")
          ? `${ay.split("-")[0].slice(-2)}-${ay.split("-")[1].slice(-2)}`
          : "26-27");
      const termStr = data.activeTermString || `${sem} ${ay.replace("-", " - ")}`;

      setCurrentSetting({
        academicYear: ay,
        semester: sem,
        semesterShort: semShort,
        academicYearShort: ayShort,
        activeTermString: termStr,
        updatedAt: data.updatedAt || null,
        updatedBy: data.updatedBy || "Super Admin"
      });
    } catch (err) {
      console.error("Failed to load academic term:", err);
      setLoadError("Could not connect to server. Term data unavailable.");
      toast.error("Could not load current term settings.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchCurrentTerm();
  }, []);

  const isValidYearFormat = (str) => {
    const match = String(str || "").match(/^(\d{4})-(\d{4})$/);
    if (!match) return false;
    return Number(match[2]) === Number(match[1]) + 1;
  };

  const activeYearEffective = isCustomYear ? customYear.trim() : selectedYear;
  const isYearReady = Boolean(activeYearEffective && isValidYearFormat(activeYearEffective));
  const isSemesterReady = isYearReady && Boolean(selectedSemester);

  const isTermUnchanged =
    isSemesterReady &&
    activeYearEffective === currentSetting.academicYear &&
    selectedSemester === currentSetting.semester;

  const handleSelectPresetYear = (year) => {
    setIsCustomYear(false);
    setCustomYear("");
    setSelectedYear(year);
    setSelectedSemester("");
  };

  const handleSelectCustomMode = () => {
    setIsCustomYear(true);
    setSelectedYear("");
    setSelectedSemester("");
  };

  const handleCustomYearChange = (e) => {
    const val = e.target.value;
    setCustomYear(val);
    if (!isValidYearFormat(val.trim())) {
      setSelectedSemester("");
    }
  };

  const computePreview = () => {
    const semShort = selectedSemester.includes("2")
      ? "2nd"
      : selectedSemester.includes("Sum")
      ? "Summer"
      : "1st";
    const ayMatch = activeYearEffective.match(/(\d{4})\D+(\d{4})/);
    const ayShort = ayMatch ? `${ayMatch[1].slice(-2)}-${ayMatch[2].slice(-2)}` : "26-27";
    const termStr = `${selectedSemester} ${activeYearEffective.replace("-", " - ")}`;
    return { semShort, ayShort, termStr };
  };

  const handleOpenConfirm = () => {
    if (!isYearReady) {
      toast.error("Please select a valid Academic Year (e.g. 2026-2027).");
      return;
    }
    if (!selectedSemester) {
      toast.error("Please select a Semester.");
      return;
    }
    if (isTermUnchanged) {
      toast("That term is already active.", { icon: "ℹ️" });
      return;
    }
    setIsConfirmModalOpen(true);
  };

  const handleCommitTermSwitch = async () => {
    setIsSaving(true);
    const preview = computePreview();
    try {
      const payload = {
        settingKey: "academic_term",
        academicYear: activeYearEffective,
        semester: selectedSemester,
        semesterShort: preview.semShort,
        academicYearShort: preview.ayShort,
        activeTermString: preview.termStr,
        activeSemesterShort: preview.semShort,
        updatedBy: "Super Admin"
      };

      const res = await fetch(`${PRE_ADVISING_API}/settings/update`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.detail || errorData.error || "Failed to update academic term.");
      }

      const resData = await res.json().catch(() => ({}));
      const updated = {
        ...payload,
        ...(resData.data || {}),
        updatedAt: resData.data?.updatedAt || new Date().toISOString()
      };

      setCurrentSetting(updated);
      setIsConfirmModalOpen(false);
      setSelectedYear("");
      setCustomYear("");
      setIsCustomYear(false);
      setSelectedSemester("");

      window.dispatchEvent(new CustomEvent("academicTermUpdated", { detail: updated }));

      toast.success(`Academic term updated to ${selectedSemester}, AY ${activeYearEffective}.`, {
        duration: 4000
      });
    } catch (err) {
      console.error("Error switching term:", err);
      toast.error(err.message || "Could not save academic term.");
    } finally {
      setIsSaving(false);
    }
  };

  const formatDate = (isoStr) => {
    if (!isoStr) return "Not updated yet";
    try {
      return new Date(isoStr).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true
      });
    } catch {
      return "Recently";
    }
  };

  return (
    <div className="min-h-screen bg-[#f8faf8] p-6 lg:p-10 font-sans text-slate-800">
      <div className="max-w-5xl mx-auto space-y-8">

        {/* HEADER */}
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
            <span>Super Admin</span>
            <span>/</span>
            <span className="text-[#2e522a]">Academic Term</span>
          </div>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl lg:text-3xl font-bold text-slate-900 tracking-tight">
                Academic Term Management
              </h1>
              <p className="text-sm text-slate-500 mt-1">
                Set the active school year and semester used by the system.
              </p>
            </div>
            <button
              type="button"
              onClick={fetchCurrentTerm}
              disabled={isLoading}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 active:scale-95 transition-all shadow-sm self-start md:self-auto cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin text-emerald-600" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* HERO BANNER: CURRENT ACTIVE TERM */}
        <div className="bg-gradient-to-r from-[#1c331a] to-[#264423] rounded-2xl p-6 lg:p-8 text-white shadow-xl relative overflow-hidden border border-[#2e522a]">
          <div className="absolute right-0 top-0 translate-x-12 -translate-y-8 opacity-10 pointer-events-none">
            <Calendar className="w-80 h-80 text-white" />
          </div>

          <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="space-y-3">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-emerald-100 text-xs font-semibold uppercase tracking-wider">
                <CalendarCheck className="w-3.5 h-3.5 text-emerald-300" />
                <span>Active Term</span>
              </div>

              <div className="text-3xl lg:text-4xl font-extrabold tracking-tight text-white flex flex-wrap items-center gap-3">
                {loadError ? (
                  <span className="text-amber-200 text-xl lg:text-2xl font-bold">{loadError}</span>
                ) : !currentSetting.academicYear ? (
                  <span className="text-emerald-100/80 text-2xl font-bold">Loading active term...</span>
                ) : (
                  <>
                    <span>{currentSetting.semester}</span>
                    <span className="text-emerald-300/60 font-light">·</span>
                    <span className="text-emerald-200">AY {currentSetting.academicYear}</span>
                  </>
                )}
              </div>
            </div>

            <div className="bg-black/20 backdrop-blur-sm rounded-xl p-4 border border-white/10 md:min-w-[240px] text-xs space-y-2">
              <div className="text-white/80 flex justify-between gap-4">
                <span>Last updated</span>
                <span className="font-medium text-white">{formatDate(currentSetting.updatedAt)}</span>
              </div>
              <div className="text-white/80 flex justify-between gap-4">
                <span>Updated by</span>
                <span className="font-medium text-white">{currentSetting.updatedBy}</span>
              </div>
            </div>
          </div>
        </div>

        {/* BEFORE CHANGING THE TERM NOTICE */}
        <div className="bg-amber-50/80 border border-amber-200/80 rounded-xl p-5 text-amber-900 text-xs leading-relaxed space-y-2 shadow-sm">
          <div className="flex items-center gap-2 font-bold text-amber-950 text-sm">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>Before Changing the Term</span>
          </div>
          <p>
            Changing the school year or semester updates what appears across Pre-Advising and Schedules. Make sure grades and sections for the current term are already done before switching.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 text-[11px] text-amber-800">
            <div className="flex items-start gap-2 bg-amber-100/50 p-2.5 rounded-lg border border-amber-200/50">
              <BookOpen className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
              <span><strong>Subjects &amp; Prerequisites:</strong> Only subjects offered in the selected semester will show up in Pre-Advising.</span>
            </div>
            <div className="flex items-start gap-2 bg-amber-100/50 p-2.5 rounded-lg border border-amber-200/50">
              <Layers className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
              <span><strong>Class Schedules:</strong> Section timetables and room schedules will switch to the selected term.</span>
            </div>
            <div className="flex items-start gap-2 bg-amber-100/50 p-2.5 rounded-lg border border-amber-200/50">
              <CalendarCheck className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
              <span><strong>Advising Records:</strong> New pre-advising records will be saved under the new school year and semester.</span>
            </div>
          </div>
        </div>

        {/* TERM CONFIGURATION CARD */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100">
            <h2 className="text-base font-bold text-slate-900">Change Academic Term</h2>
          </div>

          <div className={`p-6 lg:p-8 space-y-6 ${loadError || !currentSetting.academicYear ? "opacity-50 pointer-events-none select-none" : ""}`}>

            {/* 1. ACADEMIC YEAR ROW */}
            <div className="space-y-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 transition-colors ${
                    isYearReady
                      ? "bg-[#2e522a] text-white"
                      : "bg-[#2e522a]/15 text-[#2e522a]"
                  }`}
                >
                  {isYearReady ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : "1"}
                </span>
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Academic Year
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
                {academicYearOptions.map((year) => {
                  const isSelected = !isCustomYear && selectedYear === year;
                  const isCurrent = currentSetting.academicYear === year;
                  return (
                    <button
                      key={year}
                      type="button"
                      onClick={() => handleSelectPresetYear(year)}
                      className={`relative flex flex-col items-center justify-center p-3 rounded-xl border text-sm font-semibold transition-all cursor-pointer ${
                        isSelected
                          ? "bg-[#2e522a] border-[#2e522a] text-white shadow-md shadow-emerald-950/10 scale-[1.02]"
                          : "bg-white border-slate-200 text-slate-700 hover:border-emerald-600 hover:bg-emerald-50/30"
                      }`}
                    >
                      <span>{year}</span>
                      {isCurrent && (
                        <span
                          className={`text-[9px] font-bold uppercase tracking-wider mt-1 px-1.5 py-0.5 rounded ${
                            isSelected ? "bg-white/20 text-emerald-100" : "bg-emerald-100 text-emerald-800"
                          }`}
                        >
                          Current
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={handleSelectCustomMode}
                  className={`flex flex-col items-center justify-center p-3 rounded-xl border text-sm font-semibold transition-all cursor-pointer ${
                    isCustomYear
                      ? "bg-[#2e522a] border-[#2e522a] text-white shadow-md shadow-emerald-950/10 scale-[1.02]"
                      : "bg-white border-slate-200 text-slate-700 hover:border-emerald-600 hover:bg-emerald-50/30"
                  }`}
                >
                  <span>Custom Year</span>
                  <span className={`text-[9px] mt-1 ${isCustomYear ? "text-emerald-200" : "text-slate-400"}`}>
                    YYYY-YYYY
                  </span>
                </button>
              </div>

              {isCustomYear && (
                <div className="pt-1 max-w-sm">
                  <input
                    type="text"
                    placeholder="e.g. 2029-2030"
                    value={customYear}
                    onChange={handleCustomYearChange}
                    maxLength={9}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2e522a] focus:border-transparent font-mono"
                  />
                  {customYear.length > 0 && !isValidYearFormat(customYear.trim()) && (
                    <p className="text-[11px] text-red-600 mt-1">
                      Must follow consecutive YYYY-YYYY format (e.g. 2029-2030).
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* VISUAL DOWNWARD CONNECTOR */}
            <div className="relative flex items-center justify-center py-1">
              <div className={`w-full h-px transition-colors ${isYearReady ? "bg-[#2e522a]/30" : "bg-slate-200"}`} />
              <div
                className={`absolute w-8 h-8 rounded-full flex items-center justify-center border transition-all ${
                  isYearReady
                    ? "bg-[#2e522a] border-[#2e522a] text-white shadow-sm"
                    : "bg-slate-100 border-slate-200 text-slate-300"
                }`}
              >
                <ArrowDown className="w-4 h-4" />
              </div>
            </div>

            {/* 2. SEMESTER CARDS (VISUALLY LOCKED UNTIL YEAR IS SELECTED) */}
            <div
              aria-disabled={!isYearReady}
              className={`space-y-3 transition-all ${
                !isYearReady ? "opacity-45 pointer-events-none select-none" : ""
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 transition-colors ${
                      isSemesterReady
                        ? "bg-[#2e522a] text-white"
                        : isYearReady
                        ? "bg-[#2e522a]/15 text-[#2e522a]"
                        : "bg-slate-200 text-slate-400"
                    }`}
                  >
                    {isSemesterReady ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : "2"}
                  </span>
                  <span className={`text-xs font-bold uppercase tracking-wider ${isYearReady ? "text-slate-600" : "text-slate-400"}`}>
                    Semester
                  </span>
                </div>
                {!isYearReady && <Lock className="w-4 h-4 text-slate-400" />}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {semesterOptions.map((option) => {
                  const isDisabledOption = Boolean(option.disabled);
                  const isSelected = !isDisabledOption && isYearReady && selectedSemester === option.id;
                  const isCurrent =
                    !isDisabledOption &&
                    currentSetting.semester === option.id &&
                    activeYearEffective === currentSetting.academicYear;

                  return (
                    <button
                      key={option.id}
                      type="button"
                      disabled={!isYearReady || isDisabledOption}
                      onClick={() => !isDisabledOption && setSelectedSemester(option.id)}
                      className={`text-left relative rounded-xl border p-5 transition-all flex flex-col justify-between ${
                        isDisabledOption
                          ? "bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed"
                          : isSelected
                          ? "bg-emerald-50/60 border-[#2e522a] ring-2 ring-[#2e522a] shadow-sm cursor-pointer"
                          : "bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/50 cursor-pointer"
                      }`}
                    >
                      <div className="space-y-2 w-full">
                        <div className="flex items-center justify-between">
                          <span className={`text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded ${
                            isDisabledOption ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
                          }`}>
                            {option.badge}
                          </span>
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                              isSelected
                                ? "bg-[#2e522a] border-[#2e522a] text-white"
                                : "border-slate-300 bg-white"
                            }`}
                          >
                            {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </div>

                        <div>
                          <h3 className={`text-base font-bold ${isDisabledOption ? "text-slate-500" : "text-slate-900"}`}>{option.label}</h3>
                          <p className="text-xs text-slate-500 mt-1 leading-normal">{option.desc}</p>
                        </div>
                      </div>

                      {isCurrent && (
                        <div className="mt-4 pt-3 border-t border-slate-200/60 w-full flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Current</span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* FOOTER ACTION BAR */}
            <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-xs text-slate-500">
                {isTermUnchanged ? (
                  <span className="text-amber-700 font-medium">Already active</span>
                ) : isSemesterReady ? (
                  <div className="flex flex-wrap items-center gap-2 font-medium text-slate-700">
                    <span>{currentSetting.semester} ({currentSetting.academicYear})</span>
                    <ArrowRight className="w-3.5 h-3.5 text-emerald-700" />
                    <span className="font-bold text-[#2e522a]">
                      {selectedSemester} ({activeYearEffective})
                    </span>
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={handleOpenConfirm}
                disabled={!isSemesterReady || isTermUnchanged}
                className={`px-6 py-3 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-2 shadow-sm shrink-0 ${
                  !isSemesterReady || isTermUnchanged
                    ? "bg-slate-200 text-slate-400 cursor-not-allowed"
                    : "bg-[#2e522a] hover:bg-[#244220] active:scale-[0.98] text-white cursor-pointer"
                }`}
              >
                <span>Apply Changes</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

          </div>
        </div>

      </div>

      {/* CONFIRMATION MODAL */}
      {isConfirmModalOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-5">

            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-full bg-amber-100 flex items-center justify-center shrink-0 border border-amber-200 text-amber-700">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Change Academic Term?</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  This immediately switches the active term used by the system.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
              <div className="space-y-0.5">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Current</div>
                <div className="font-semibold text-slate-700">{currentSetting.semester}</div>
                <div className="text-slate-500">AY {currentSetting.academicYear}</div>
              </div>

              <div className="space-y-0.5 border-l border-slate-200 pl-3">
                <div className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">New</div>
                <div className="font-bold text-slate-900">{selectedSemester}</div>
                <div className="text-emerald-700 font-semibold">AY {activeYearEffective}</div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setIsConfirmModalOpen(false)}
                disabled={isSaving}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCommitTermSwitch}
                disabled={isSaving}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-[#2e522a] hover:bg-[#244220] text-white shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
              >
                {isSaving ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Confirm Change</span>
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}

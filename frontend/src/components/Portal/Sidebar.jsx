import React, { useState, useEffect } from 'react';
import iitiLogo from '../../assets/iitilogo.png';
import '../../stylesheets/Portal/sidebar.css';
import { PRE_ADVISING_API } from '../../pages/Pre-advising/services/api';

export function Sidebar({ activeTab, setActiveTab, onLogout }) {
  const [isPreAdmissionExpanded, setIsPreAdmissionExpanded] = useState(false);
  const [isPreEnrollmentExpanded, setIsPreEnrollmentExpanded] = useState(false);
  const [isPortalExpanded, setIsPortalExpanded] = useState(false);
  const [isGradingExpanded, setIsGradingExpanded] = useState(false);
  const [isPreAdvisingExpanded, setIsPreAdvisingExpanded] = useState(false);

  // Global Academic Term state
  const [activeTerm, setActiveTerm] = useState({
    semester: '1st Semester',
    academicYear: '2026-2027'
  });

  useEffect(() => {
    let isMounted = true;
    const fetchTerm = async () => {
      try {
        const res = await fetch(`${PRE_ADVISING_API}/settings`);
        if (res.ok && isMounted) {
          const data = await res.json();
          const sem = data.semester || (data.activeSemesterShort ? `${data.activeSemesterShort} Semester` : '1st Semester');
          const ay = data.academicYear || data.schoolYear || '2026-2027';
          setActiveTerm({ semester: sem, academicYear: ay });
        }
      } catch (err) {
        // Silently use defaults if offline
      }
    };

    fetchTerm();

    // Listen to real-time term updates from AcademicTermSettings page
    const handleTermUpdated = (event) => {
      if (event?.detail) {
        const d = event.detail;
        const sem = d.semester || (d.activeSemesterShort ? `${d.activeSemesterShort} Semester` : '1st Semester');
        const ay = d.academicYear || d.schoolYear || '2026-2027';
        setActiveTerm({ semester: sem, academicYear: ay });
      }
    };

    window.addEventListener('academicTermUpdated', handleTermUpdated);
    return () => {
      isMounted = false;
      window.removeEventListener('academicTermUpdated', handleTermUpdated);
    };
  }, []);

  const mainMenuItems = [
    { id: 'evaluation', label: 'Evaluation System' },
  ];

  const preAdvisingMenuItems = [
    { id: 'pre-advising-dashboard', label: 'Dashboard' },
    { id: 'pre-advising-roster', label: 'Student Roster' },
    { id: 'pre-advising-advising', label: 'Pre-Advising' },
    { id: 'pre-advising-schedule', label: 'Schedule' },
    { id: 'pre-advising-report', label: 'Report' },
  ];

  const preEnrollmentMenuItems = [
    { id: 'pre-enrollment-dashboard', label: 'Dashboard' },
    { id: 'pre-enrollment-students', label: 'Students' },
    { id: 'pre-enrollment-curriculum', label: 'Curriculum' },
    { id: 'pre-enrollment-sections', label: 'Sections' },
    { id: 'pre-enrollment-schedules', label: 'Schedules' },
  ];

  const preAdmissionMenuItems = [
    { id: 'pre-admission-dashboard', label: 'Dashboard' },
    { id: 'pre-admission-applications', label: 'Applications' },
    { id: 'pre-admission-pre-admission', label: 'Pre-Admission' },
    { id: 'pre-admission-post-admission', label: 'Post-Admission' },
    { id: 'pre-admission-settings', label: 'Settings' },
  ];

  const portalMenuItems = [
    { id: 'broadcast', label: 'Broadcast' },
    { id: 'students-request', label: 'Students Request' },
  ];
  const gradingMenuItems = [
    { id: 'grading-accounts', label: 'Manage Accounts' },
    { id: 'grading-view-grade', label: 'View Grade' },
    { id: 'grading-components', label: 'Grade Components' },
    { id: 'grading-deadlines', label: 'Deadlines & Reminders' },
  ];

  return (
    <aside className="admin-sidebar">
      <div className="brand-container">
        <img src={iitiLogo} alt="IITI Logo" className="brand-logo" />
        <div>
          <h2 className="brand-title">Admin</h2>
          <span className="brand-sub">IITI System</span>
        </div>
      </div>

      <nav className="sidebar-nav">
        {/* GLOBAL ACTIVE ACADEMIC TERM DISPLAY / SWITCHER SHORTCUT */}
        <div className="active-term-card-container">
          <button
            type="button"
            onClick={() => setActiveTab('academic-term-settings')}
            className={`active-term-card ${activeTab === 'academic-term-settings' ? 'active' : ''}`}
            title="Click to manage Academic Year & Semester"
          >
            <div className="active-term-header">
              <div className="active-term-badge">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                  <line x1="16" y1="2" x2="16" y2="6"></line>
                  <line x1="8" y1="2" x2="8" y2="6"></line>
                  <line x1="3" y1="10" x2="21" y2="10"></line>
                </svg>
                <span>ACADEMIC TERM</span>
              </div>
              <span className="active-term-action">Change</span>
            </div>

            <div className="active-term-body">
              <span className="active-term-semester">{activeTerm.semester}</span>
              <span className="active-term-sep">·</span>
              <span className="active-term-year">A.Y. {activeTerm.academicYear}</span>
            </div>
          </button>
        </div>

        {/* Pre-Admission Dropdown */}
        <div className="nav-group">
          <button
            onClick={() => setIsPreAdmissionExpanded(!isPreAdmissionExpanded)}
            className={`nav-item nav-item-dropdown ${activeTab.startsWith('pre-admission-') ? 'active' : ''}`}
          >
            <span>Pre-Admission</span>
            <span className={`dropdown-arrow ${isPreAdmissionExpanded ? 'open' : ''}`}>▼</span>
          </button>

          {/* Expanded Submenu */}
          {isPreAdmissionExpanded && (
            <div className="submenu">
              {preAdmissionMenuItems.map((subItem) => (
                <button
                  key={subItem.id}
                  onClick={() => setActiveTab(subItem.id)}
                  className={`submenu-item ${activeTab === subItem.id ? 'active' : ''}`}
                >
                  {subItem.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Pre-Enrollment Dropdown */}
        <div className="nav-group">
          <button
            onClick={() => setIsPreEnrollmentExpanded(!isPreEnrollmentExpanded)}
            className={`nav-item nav-item-dropdown ${activeTab.startsWith('pre-enrollment-') ? 'active' : ''}`}
          >
            <span>Pre-Enrollment</span>
            <span className={`dropdown-arrow ${isPreEnrollmentExpanded ? 'open' : ''}`}>▼</span>
          </button>

          {isPreEnrollmentExpanded && (
            <div className="submenu">
              {preEnrollmentMenuItems.map((subItem) => (
                <button
                  key={subItem.id}
                  onClick={() => setActiveTab(subItem.id)}
                  className={`submenu-item ${activeTab === subItem.id ? 'active' : ''}`}
                >
                  {subItem.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Pre-Advising Dropdown */}
        <div className="nav-group">
          <button
            onClick={() => setIsPreAdvisingExpanded(!isPreAdvisingExpanded)}
            className={`nav-item nav-item-dropdown ${activeTab.startsWith('pre-advising-') ? 'active' : ''}`}
          >
            <span>Pre-Advising</span>
            <span className={`dropdown-arrow ${isPreAdvisingExpanded ? 'open' : ''}`}>▼</span>
          </button>

          {isPreAdvisingExpanded && (
            <div className="submenu">
              {preAdvisingMenuItems.map((subItem) => (
                <button
                  key={subItem.id}
                  onClick={() => setActiveTab(subItem.id)}
                  className={`submenu-item ${activeTab === subItem.id ? 'active' : ''}`}
                >
                  {subItem.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Main Nav Items */}
        {mainMenuItems.map((item) => (
          <button
            key={item.id}
            onClick={() => setActiveTab(item.id)}
            className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
          >
            <span>{item.label}</span>
          </button>
        ))}

        {/* Grading System Dropdown */}
        <div className="nav-group">
          <button
            onClick={() => setIsGradingExpanded(!isGradingExpanded)}
            className={`nav-item nav-item-dropdown ${activeTab.startsWith('grading-') ? 'active' : ''}`}
          >
            <span>Grading System</span>
            <span className={`dropdown-arrow ${isGradingExpanded ? 'open' : ''}`}>▼</span>
          </button>

          {isGradingExpanded && (
            <div className="submenu">
              {gradingMenuItems.map((subItem) => (
                <button
                  key={subItem.id}
                  onClick={() => setActiveTab(subItem.id)}
                  className={`submenu-item ${activeTab === subItem.id ? 'active' : ''}`}
                >
                  {subItem.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Student Portal Dropdown */}
        <div className="nav-group">
          <button
            onClick={() => setIsPortalExpanded(!isPortalExpanded)}
            className={`nav-item nav-item-dropdown ${activeTab.startsWith('portal-') || ['broadcast', 'students-request'].includes(activeTab) ? 'active' : ''}`}
          >
            <span>Student Portal</span>
            <span className={`dropdown-arrow ${isPortalExpanded ? 'open' : ''}`}>▼</span>
          </button>

          {/* Expanded Submenu */}
          {isPortalExpanded && (
            <div className="submenu">
              {portalMenuItems.map((subItem) => (
                <button
                  key={subItem.id}
                  onClick={() => setActiveTab(subItem.id)}
                  className={`submenu-item ${activeTab === subItem.id ? 'active' : ''}`}
                >
                  {subItem.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </nav>

      <div className="sidebar-footer">
        <div className="admin-user-details">
          <div className="admin-avatar">A</div>
          <div className="admin-info">
            <div className="admin-name">System Admin</div>
            <div className="admin-role">Administrator</div>
          </div>
        </div>

        <button
          className="logout-btn"
          onClick={onLogout}
          title="Sign Out"
          type="button"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
          </svg>
        </button>
      </div>
    </aside>
  );
}

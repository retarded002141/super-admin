"""Schedule enrichment, overlap detection and the existing greedy generator."""
import re
from copy import deepcopy
from ..core import number, text, year_number

VALID_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
VALID_START_TIMES = list(range(420, 1200, 30))


def parse_time(value):
    if value is None or isinstance(value, bool) or text(value) == '':
        return None
    match = re.fullmatch(r'(\d{1,2}):(\d{2})\s*(AM|PM)?', text(value), re.I)
    if match:
        hour, minute = int(match[1]), int(match[2])
        if minute > 59 or hour > (12 if match[3] else 23) or (match[3] and hour < 1):
            return None
        if match[3]:
            hour = hour % 12 + (12 if match[3].upper() == 'PM' else 0)
        return hour * 60 + minute
    return number(value, None)


def display_time(value):
    minutes = parse_time(value)
    if minutes is None:
        return ''
    hour = int(minutes // 60) % 24
    return f"{hour % 12 or 12}:{int(minutes % 60):02d} {'PM' if hour >= 12 else 'AM'}"


def term_key(value):
    raw = text(value).lower()
    if '1' in raw or 'first' in raw:
        return '1st Semester'
    if '2' in raw or 'second' in raw:
        return '2nd Semester'
    return raw or '1st Semester'


def academic_key(value):
    return re.sub(r'\s*-\s*', ' - ', text(value))


def days(entry):
    raw = entry.get('days') if isinstance(entry.get('days'), list) else [entry.get('day')]
    return list(dict.fromkeys(text(day) for day in raw if text(day)))


def section_label(schedule, entry=None):
    entry = entry or {}
    # Master schedules can contain classes from several sections and year levels.
    raw = text(entry.get('sectionName', entry.get('section')))
    if raw:
        match = re.search(r'([1-4])[-_\s]*([A-Za-z]+)$', raw)
        return match[1] + match[2] if match else raw
    year = text(schedule.get('year'))
    section = text(schedule.get('section'))
    if section:
        return section if not year or section.startswith(year) else year + section
    return 'Unassigned'


def curriculum_entries(document):
    if isinstance(document.get('semesters'), list):
        return [(subject, term.get('semester')) for term in document['semesters'] for subject in term.get('subjects', [])]
    return [(subject, document.get('semester')) for subject in document.get('subjects', [])]


def enrich(schedules, curricula):
    lookup, by_code = {}, {}
    for document in curricula:
        year = document.get('year') or year_number(document.get('_id'))
        for subject, term in curriculum_entries(document):
            code = text(subject.get('subject_code', subject.get('code'))).upper()
            if not code:
                continue
            details = {'title': text(subject.get('title')), 'units': number(subject.get('units'))}
            lookup[(year_number(year), term_key(term), code)] = details
            by_code.setdefault(code, details)
    result = deepcopy(schedules)
    for schedule in result:
        for entry in schedule.get('classes') or []:
            code = text(entry.get('subjectCode', entry.get('subject_code'))).upper()
            match = re.search(r'([1-4])\s*[-_/\s]?\s*[A-Za-z]+$', text(entry.get('sectionName')))
            year = schedule.get('year') or (match[1] if match else year_number(schedule.get('curriculum_id')))
            details = lookup.get((year_number(year), term_key(schedule.get('semester')), code), by_code.get(code))
            if details:
                entry.update(subjectName=details['title'], subjectTitle=details['title'], units=details['units'])
            else:
                entry.setdefault('subjectName', '')
                entry.setdefault('subjectTitle', '')
                entry['units'] = number(entry.get('units'))
    return result


def build_existing_section_lookup(sections):
    names = set()
    by_semester = {}
    for item in sections or []:
        year = text(item.get('year'))
        sec = text(item.get('section'))
        if not sec:
            continue
        label = (sec if not year or sec.startswith(year) else year + sec).strip().lower()
        if not label:
            continue
        names.add(label)
        sem_raw = text(item.get('semester'))
        if sem_raw:
            sem_key = term_key(sem_raw).lower()
            by_semester.setdefault(sem_key, set()).add(label)
    return names, by_semester


def is_existing_section(section, sem, existing_names, by_semester):
    sec_norm = text(section).lower()
    if not sec_norm or sec_norm not in existing_names:
        return False
    sem_norm = term_key(sem).lower() if text(sem) else ''
    if sem_norm and sem_norm in by_semester:
        return sec_norm in by_semester[sem_norm]
    return True


def detect_conflicts(schedules, existing_sections=None, always_include_schedule_ids=None):
    existing_names, by_semester = (
        build_existing_section_lookup(existing_sections)
        if existing_sections is not None
        else (None, None)
    )
    always_include_ids = {text(sid) for sid in (always_include_schedule_ids or []) if text(sid)}
    sessions = []
    for schedule in schedules:
        schedule_id = str(schedule.get('_id', ''))
        sem_value = term_key(schedule.get('semester'))
        for index, entry in enumerate(schedule.get('classes') or []):
            start, end = parse_time(entry.get('startTime')), parse_time(entry.get('endTime'))
            if start is None or end is None or start >= end or not days(entry):
                continue
            sec_value = section_label(schedule, entry)
            if (
                existing_names is not None
                and schedule_id not in always_include_ids
                and not is_existing_section(sec_value, sem_value, existing_names, by_semester)
            ):
                continue
            sessions.append({'scheduleId': schedule_id, 'classIndex': index,
                'section': sec_value, 'semester': sem_value,
                'schoolYear': academic_key(schedule.get('academicYear', schedule.get('academic_year'))),
                'subjectCode': text(entry.get('subjectCode')) or 'Unknown Subject',
                'instructor': text(entry.get('profName', entry.get('profId', entry.get('instructor')))),
                'room': text(entry.get('roomName', entry.get('roomId', entry.get('room')))),
                'days': days(entry), 'start': start, 'end': end,
                'time': f'{display_time(start)} - {display_time(end)}'})
    conflicts, seen = [], set()
    invalid = {'tba', 'unassigned', 'none', 'n/a', ''}
    for i, left in enumerate(sessions):
        for right in sessions[i + 1:]:
            if (left['semester'], left['schoolYear']) != (right['semester'], right['schoolYear']):
                continue
            if not (left['start'] < right['end'] and right['start'] < left['end']):
                continue
            right_days_lower = {day.lower() for day in right['days']}
            common_days = [day for day in left['days'] if day.lower() in right_days_lower]
            for day in common_days:
                for kind, field in [('section', 'section'), ('instructor', 'instructor'), ('room', 'room')]:
                    value = left[field]
                    left_norm = re.sub(r'\s+', ' ', value).strip().lower()
                    right_norm = re.sub(r'\s+', ' ', right[field]).strip().lower()
                    if left_norm in invalid | ({'online'} if kind == 'room' else set()) or left_norm != right_norm:
                        continue
                    key = (kind, left_norm, day.lower(), left['semester'], left['schoolYear'], left['scheduleId'], left['classIndex'], right['scheduleId'], right['classIndex'])
                    if key in seen:
                        continue
                    seen.add(key)
                    message = f"{kind.capitalize()} conflict: {value} has overlapping {left['subjectCode']} ({left['section']}) and {right['subjectCode']} ({right['section']}) classes on {day}, {display_time(max(left['start'], right['start']))} - {display_time(min(left['end'], right['end']))}."
                    conflicts.append({'type': kind, 'severity': 'error', 'day': day, 'scheduleId': left['scheduleId'],
                        'scheduleIds': [left['scheduleId'], right['scheduleId']],
                        'section': left['section'], 'sections': [left['section'], right['section']],
                        'semester': left['semester'], 'schoolYear': left['schoolYear'],
                        field: value, 'subjectCodes': [left['subjectCode'], right['subjectCode']],
                        'classA': {k: left[k] for k in ['subjectCode', 'time', 'section']},
                        'classB': {k: right[k] for k in ['subjectCode', 'time', 'section']}, 'message': message})
    count = len(conflicts)
    return {'hasConflicts': bool(count), 'conflictsCount': count, 'conflicts': conflicts,
            'status': {'hasConflicts': bool(count), 'message': f"{count} Schedule Conflict{'s' if count != 1 else ''} Detected" if count else 'No Schedule Conflicts Detected',
                       'description': 'Review overlapping section, instructor, or room assignments.' if count else 'All assigned schedules passed validation.'}}


def solve(workload):
    scheduled, unassigned = [], []
    for session in sorted(workload, key=lambda row: not row['isLaboratory']):
        assigned = False
        for day in VALID_DAYS:
            if assigned:
                break
            for start in VALID_START_TIMES:
                if assigned:
                    break
                end = start + session['durationMinutes']
                if end > 1200 or end <= start:
                    continue
                for room in session['candidateRooms']:
                    if assigned:
                        break
                    for professor in session['candidateProfs']:
                        trial = {k: session[k] for k in ['sectionName', 'subjectCode', 'semester']}
                        trial.update(day=day, startTime=start, endTime=end, roomId=text(room.get('id', room.get('_id'))),
                            roomName=text(room.get('name')), profId=text(professor.get('id', professor.get('_id'))), profName=text(professor.get('name')))
                        overlaps = any(old['semester'] == trial['semester'] and old['day'] == day and start < old['endTime'] and old['startTime'] < end
                            and (old['roomId'] == trial['roomId'] or old['profId'] == trial['profId'] or old['sectionName'] == trial['sectionName']) for old in scheduled)
                        if not overlaps:
                            scheduled.append(trial)
                            assigned = True
                            break
        if not assigned:
            unassigned.append(f"{session['subjectCode']} for {session['sectionName']}")
    return {'masterSchedule': scheduled, 'unassignedSessions': unassigned}

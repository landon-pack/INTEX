# Builds the workbook showing how sample information is split into tables to avoid repeating facts.
"""Build the SRCA normalization workbook in the IS 402 tab layout.

Edit the lists in this file, then run:

    python3 database/build_normalization.py

Each tab has four sections: field results, prospects, logins, and pages.
Sample rows show the repeating groups. They are not the published
November 2026 totals.

Assumptions baked into the keys
- One field entry per project per day. A second entry that day needs an
  Entry Number on the key.
- Community name uniquely identifies a community, so province is a fact
  about the community.
- Staff email uniquely identifies a staff member.
- One login attempt per staff email per timestamp.
- One note and one status change per prospect per timestamp.
- Pillars, support types, notes, and status changes repeat independently,
  so 1NF does not cross them into one row.
- Page slug uniquely identifies a page. Template pages have no versions.
  Block order is unique within a page version.
"""

from datetime import date, datetime
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

OUT = "database/SRCA-DatabaseNormalization.xlsx"

STAFF = [
    {"email": "rita.sale@solomonrise.org", "name": "Rita Sale", "role": "viewer", "active": "Yes", "password_set": "Yes", "mfa": "No"},
    {"email": "tina.haro@solomonrise.org", "name": "Tina Haro", "role": "viewer", "active": "Yes", "password_set": "Yes", "mfa": "No"},
    {"email": "corey.bennett@solomonrise.org", "name": "Corey Bennett", "role": "editor", "active": "Yes", "password_set": "Yes", "mfa": "Yes"},
    {"email": "janis.bennett@solomonrise.org", "name": "Janis Bennett", "role": "admin", "active": "Yes", "password_set": "Yes", "mfa": "Yes"},
]

PROJECTS = [
    {
        "name": "White River WASH",
        "pillar": "Basic human needs",
        "community": "White River",
        "province": "Guadalcanal",
        "kind": "project",
        "description": "Household WASH station with water, a toilet, a shower, and a sink",
        "start_date": date(2026, 2, 1),
        "goal": None,
    },
    {
        "name": "Cafe and shave ice shop",
        "pillar": "Job creation",
        "community": "Henderson",
        "province": "Guadalcanal",
        "kind": "business",
        "description": "SR&C-owned cafe and shave ice shop, led by the women's team",
        "start_date": date(2026, 1, 15),
        "goal": "Planning. Not trading, so not self-sustaining yet",
    },
    {
        "name": "Naha school fees",
        "pillar": "Education",
        "community": "Naha",
        "province": "Guadalcanal",
        "kind": "project",
        "description": "School fees, uniforms, books, and supplies for member families",
        "start_date": date(2026, 1, 10),
        "goal": None,
    },
    {
        "name": "Auki food support",
        "pillar": "Basic human needs",
        "community": "Auki",
        "province": "Malaita",
        "kind": "project",
        "description": "Food support for widows and single mothers with no income and no family help",
        "start_date": date(2026, 2, 20),
        "goal": None,
    },
]

ENTRIES = [
    {
        "project": "White River WASH",
        "entry_date": date(2026, 3, 2),
        "entry_type": "visit",
        "lat": -9.4300,
        "lon": 159.9050,
        "people_served": None,
        "employees": None,
        "hours": None,
        "revenue": None,
        "note": "Tank, sink, and shower installed",
        "recorded_by": "rita.sale@solomonrise.org",
        "review_status": "pending",
        "reviewed_by": None,
        "reviewed_at": None,
        "photos": [
            {
                "file": "white-river-tank.jpg",
                "consent_name": "Mary Tafo",
                "consent_date": date(2026, 3, 2),
                "is_child": False,
                "guardian": None,
            },
            {
                "file": "white-river-child.jpg",
                "consent_name": "Mary Tafo",
                "consent_date": date(2026, 3, 2),
                "is_child": True,
                "guardian": "Mary Tafo",
            },
        ],
    },
    {
        "project": "White River WASH",
        "entry_date": date(2026, 3, 18),
        "entry_type": "people served",
        "lat": -9.4300,
        "lon": 159.9050,
        "people_served": 14,
        "employees": None,
        "hours": None,
        "revenue": None,
        "note": "Follow-up. Station in use by the household",
        "recorded_by": "rita.sale@solomonrise.org",
        "review_status": "approved",
        "reviewed_by": "corey.bennett@solomonrise.org",
        "reviewed_at": date(2026, 3, 19),
        "photos": [
            {
                "file": "white-river-followup.jpg",
                "consent_name": "Mary Tafo",
                "consent_date": date(2026, 3, 18),
                "is_child": False,
                "guardian": None,
            },
        ],
    },
    {
        "project": "Cafe and shave ice shop",
        "entry_date": date(2026, 3, 12),
        "entry_type": "business metrics",
        "lat": -9.4270,
        "lon": 160.0530,
        "people_served": None,
        "employees": None,
        "hours": None,
        "revenue": None,
        "note": "Not open. Hiring, hours, and revenue have not been recorded",
        "recorded_by": "tina.haro@solomonrise.org",
        "review_status": "approved",
        "reviewed_by": "corey.bennett@solomonrise.org",
        "reviewed_at": date(2026, 3, 13),
        "photos": [
            {
                "file": "henderson-site.jpg",
                "consent_name": "Tina Haro",
                "consent_date": date(2026, 3, 12),
                "is_child": False,
                "guardian": None,
            },
        ],
    },
    {
        "project": "Naha school fees",
        "entry_date": date(2026, 2, 28),
        "entry_type": "people served",
        "lat": -9.4280,
        "lon": 159.9680,
        "people_served": 36,
        "employees": None,
        "hours": None,
        "revenue": None,
        "note": "Term 1 fees recorded for member families in Naha",
        "recorded_by": "rita.sale@solomonrise.org",
        "review_status": "approved",
        "reviewed_by": "corey.bennett@solomonrise.org",
        "reviewed_at": date(2026, 3, 1),
        "photos": [
            {
                "file": "naha-fees.jpg",
                "consent_name": "Ruth Idu",
                "consent_date": date(2026, 2, 28),
                "is_child": True,
                "guardian": "Ruth Idu",
            },
        ],
    },
    {
        "project": "Auki food support",
        "entry_date": date(2026, 3, 10),
        "entry_type": "people served",
        "lat": -8.7670,
        "lon": 160.6980,
        "people_served": 15,
        "employees": None,
        "hours": None,
        "revenue": None,
        "note": "Food delivery for widows and single mothers",
        "recorded_by": "tina.haro@solomonrise.org",
        "review_status": "pending",
        "reviewed_by": None,
        "reviewed_at": None,
        "photos": [
            {
                "file": "auki-food.jpg",
                "consent_name": "Grace Fono",
                "consent_date": date(2026, 3, 10),
                "is_child": False,
                "guardian": None,
            },
        ],
    },
]

TITLE = "SOLOMON RISE & CARE DATABASE"
PK = "Project, Entry Date, Photo Number"

PARTIAL = [
    "Project --> Pillar, Community, Province, Kind, Description, Start Date, Self-Sustaining Goal",
    "Project, Entry Date --> Entry Type, Latitude, Longitude, People Served, Employees, Hours Worked, Monthly Revenue, Note, Recorded By Email, Recorded By Name, Recorded By Role, Review Status, Reviewed By Email, Reviewed By Name, Reviewed At",
]
TRANSITIVE = [
    "Community --> Province",
    "Recorded By Email --> Recorded By Name, Recorded By Role",
    "Reviewed By Email --> Reviewed By Name",
]

PROSPECTS = [
    {
        "email": "maya.chen@example.com",
        "name": "Maya Chen",
        "kind": "Person",
        "contact_name": None,
        "relationship": "individual donor",
        "source": "website inquiry",
        "message": "I want to help pay school fees for member families.",
        "source_page": "/donate",
        "university_program": None,
        "organization": None,
        "org_role": None,
        "country": "United States",
        "phone": "+1-801-555-0142",
        "pillars": ["Education", "Basic human needs"],
        "supports": ["funding"],
        "giving_range": "1000-2000",
        "estimated": 1500,
        "currency": "USD",
        "interest": "Naha school fees",
        "owner": "corey.bennett@solomonrise.org",
        "next_follow_up": date(2026, 3, 12),
        "consent": "Yes",
        "newsletter": "Yes",
        "notes": [
            {"author": "corey.bennett@solomonrise.org", "text": "Thanked her for the school-fees inquiry", "at": datetime(2026, 3, 2, 10, 0)},
        ],
        "statuses": [
            {"name": "New", "at": datetime(2026, 3, 1, 9, 0)},
            {"name": "Contacted", "at": datetime(2026, 3, 2, 10, 30)},
        ],
    },
    {
        "email": "jonah.hale@example.com",
        "name": "Jonah Hale",
        "kind": "Person",
        "contact_name": None,
        "relationship": "investor",
        "source": "staff research",
        "message": None,
        "source_page": None,
        "university_program": None,
        "organization": "Hale Pacific",
        "org_role": "Principal",
        "country": "Australia",
        "phone": "+61-400-555-0198",
        "pillars": ["Job creation"],
        "supports": ["funding", "expertise"],
        "giving_range": "10000-25000",
        "estimated": 15000,
        "currency": "USD",
        "interest": "Cafe and shave ice shop",
        "owner": "corey.bennett@solomonrise.org",
        "next_follow_up": date(2026, 4, 8),
        "consent": "No",
        "newsletter": "No",
        "notes": [
            {"author": "corey.bennett@solomonrise.org", "text": "Researched from a Honiara business listing", "at": datetime(2026, 4, 1, 14, 20)},
        ],
        "statuses": [
            {"name": "Prospect", "at": datetime(2026, 4, 1, 14, 20)},
        ],
    },
    {
        "email": "grants@islandedutrust.example",
        "name": "Island Education Trust",
        "kind": "Organization",
        "contact_name": "Amina Rere",
        "relationship": "institutional funder",
        "source": "referral",
        "message": None,
        "source_page": None,
        "university_program": None,
        "organization": "Island Education Trust",
        "org_role": "Grants officer",
        "country": "Solomon Islands",
        "phone": "+677-555-0104",
        "pillars": ["Education", "Job creation"],
        "supports": ["funding", "in-kind"],
        "giving_range": "50000-100000",
        "estimated": 80000,
        "currency": "SBD",
        "interest": "General fund",
        "owner": "corey.bennett@solomonrise.org",
        "next_follow_up": date(2026, 5, 20),
        "consent": "Yes",
        "newsletter": "No",
        "notes": [
            {"author": "corey.bennett@solomonrise.org", "text": "Referral from a Honiara chamber contact", "at": datetime(2026, 5, 6, 11, 0)},
            {"author": "tina.haro@solomonrise.org", "text": "Sent the one-page brief", "at": datetime(2026, 5, 7, 16, 10)},
        ],
        "statuses": [
            {"name": "Contacted", "at": datetime(2026, 5, 6, 11, 0)},
            {"name": "In conversation", "at": datetime(2026, 5, 7, 16, 10)},
        ],
    },
    {
        "email": "sara.ng@example.edu",
        "name": "Sara Ng",
        "kind": "Person",
        "contact_name": None,
        "relationship": "university",
        "source": "event",
        "message": None,
        "source_page": None,
        "university_program": "BYU information systems",
        "organization": "BYU Marriott",
        "org_role": "Student lead",
        "country": "United States",
        "phone": "+1-385-555-0177",
        "pillars": ["Education"],
        "supports": ["student projects", "mentoring"],
        "giving_range": None,
        "estimated": None,
        "currency": None,
        "interest": "White River WASH",
        "owner": "tina.haro@solomonrise.org",
        "next_follow_up": date(2026, 2, 27),
        "consent": "Yes",
        "newsletter": "Yes",
        "notes": [
            {"author": "tina.haro@solomonrise.org", "text": "Met at the campus project night", "at": datetime(2026, 2, 18, 18, 0)},
            {"author": "corey.bennett@solomonrise.org", "text": "Offered a student WASH scope", "at": datetime(2026, 2, 20, 9, 30)},
        ],
        "statuses": [
            {"name": "Prospect", "at": datetime(2026, 2, 16, 9, 0)},
            {"name": "Contacted", "at": datetime(2026, 2, 18, 18, 0)},
        ],
    },
]

LOGINS = [
    ("rita.sale@solomonrise.org", [
        (datetime(2026, 11, 2, 9, 14), "failure", "203.0.113.10"),
        (datetime(2026, 11, 2, 9, 15), "success", "203.0.113.10"),
    ]),
    ("tina.haro@solomonrise.org", [
        (datetime(2026, 11, 3, 14, 2), "success", "203.0.113.21"),
        (datetime(2026, 11, 8, 8, 40), "failure", "198.51.100.14"),
    ]),
    ("corey.bennett@solomonrise.org", [
        (datetime(2026, 11, 4, 11, 30), "success", "203.0.113.44"),
        (datetime(2026, 11, 11, 16, 5), "success", "203.0.113.44"),
    ]),
    ("janis.bennett@solomonrise.org", [
        (datetime(2026, 11, 1, 7, 55), "failure", "192.0.2.18"),
        (datetime(2026, 11, 1, 7, 56), "success", "192.0.2.18"),
    ]),
]

PAGES = [
    {"slug": "home", "name": "Home", "kind": "template", "published": None, "versions": []},
    {"slug": "about", "name": "About", "kind": "template", "published": None, "versions": []},
    {"slug": "our-work", "name": "Our Work", "kind": "template", "published": None, "versions": []},
    {
        "slug": "school-partners",
        "name": "School partners",
        "kind": "blocks",
        "published": 1,
        "versions": [
            {
                "n": 1,
                "by": "janis.bennett@solomonrise.org",
                "at": datetime(2026, 10, 1, 9, 0),
                "note": "Published version",
                "blocks": [
                    {"order": 1, "type": "heading", "heading": "Partner with schools"},
                    {"order": 2, "type": "text", "text": "Student teams can support school fees and WASH."},
                    {"order": 3, "type": "record list", "record_type": "projects"},
                ],
            },
            {
                "n": 2,
                "by": "corey.bennett@solomonrise.org",
                "at": datetime(2026, 11, 12, 14, 0),
                "note": "Draft backup, not published",
                "blocks": [
                    {"order": 1, "type": "heading", "heading": "University partners"},
                    {"order": 2, "type": "photo", "photo": "school-visit.jpg", "caption": "A school visit in Honiara"},
                    {"order": 3, "type": "button", "button_label": "Talk with us", "button_link": "/contact"},
                ],
            },
        ],
    },
]

PROSPECT_PARTIAL = [
    "Email --> Prospect Name, Prospect Kind, Contact Name, Relationship, Source, Message, Source Page, University Program, Organization, Org Role, Country, Phone, Giving Range, Estimated Amount, Currency, Interest Target, Owner Email, Owner Name, Owner Role, Next Follow-Up, Consent To Contact, Newsletter",
    "Email, Note At --> Note Author, Note Text",
    "Email, Status At --> Status Name",
]
PROSPECT_TRANSITIVE = [
    "Owner Email --> Owner Name, Owner Role",
]
PROSPECT_CALCULATED = [
    "Current status is the Status Name on the latest Status At",
    "No response in 5 business days is calculated from that time",
    "The same email is the same prospect, including a second website inquiry",
]
LOGIN_PARTIAL = [
    "Email --> Name, Role, Active, Password Set, MFA Enrolled",
]
LOGIN_CALCULATED = [
    "Password and MFA secret are never stored",
    "Failed attempt count, lockout, and last successful login are calculated from Login Attempt rows",
]
PAGE_PARTIAL = [
    "Page Slug --> Page Name, Page Kind, Published Version",
    "Page Slug, Version Number --> Saved By Email, Saved At, Change Note",
]
PAGE_CALCULATED = [
    "Home, About, and Our Work are template pages. They have no version rows. The app fills them from projects, businesses, and approved field entries",
    "A record list block stores the record type only. Result counts stay on the field entries",
    "HTML, CSS, and JavaScript are not stored. A block holds the short fields for its type",
    "Each Page Version and its Block rows are the backup. Restore changes Published Version and keeps every row",
    "A version is a draft when its Version Number is not the Published Version",
]

NAVY = "1F4E79"
HEADER_FILL = PatternFill("solid", fgColor="D6E3F0")
PK_FILL = PatternFill("solid", fgColor="FFF2CC")
TITLE_FONT = Font(bold=True, size=16, color=NAVY)
SECTION_FONT = Font(bold=True, size=13, color=NAVY)
HEADER_FONT = Font(bold=True)
LABEL_FONT = Font(bold=True, size=12)
THIN = Border(
    left=Side(style="thin", color="BFBFBF"),
    right=Side(style="thin", color="BFBFBF"),
    top=Side(style="thin", color="BFBFBF"),
    bottom=Side(style="thin", color="BFBFBF"),
)
WRAP = Alignment(vertical="center", wrap_text=True)


# Finds the staff record that matches the supplied email address.
def staff_by_email(email):
    if not email:
        return None
    for person in STAFF:
        if person["email"] == email:
            return person
    raise KeyError(email)


# Finds the project record that matches the supplied project name.
def project_by_name(name):
    for project in PROJECTS:
        if project["name"] == name:
            return project
    raise KeyError(name)


# Formats staff details as one readable spreadsheet cell.
def person_cell(email):
    person = staff_by_email(email)
    if not person:
        return None
    return f"{person['name']} | {person['email']} | {person['role']}"


# Formats photo and consent details as one spreadsheet cell.
def photo_cell(photo):
    child = "child" if photo["is_child"] else "not a child"
    guardian = photo["guardian"] or ""
    return (
        f"{photo['file']} | {photo['consent_name']} | "
        f"{photo['consent_date'].isoformat()} | {child} | {guardian}"
    )


# Present the source information with repeating groups before splitting it into separate rows.
def unnormalized_rows():
    rows = []
    for entry in ENTRIES:
        project = project_by_name(entry["project"])
        photos = entry["photos"]
        if not photos or len(photos) > 2:
            raise ValueError(f"{entry['project']} on {entry['entry_date']} needs 1 or 2 photos in this pass")
        rows.append([
            project["name"],
            project["pillar"],
            project["community"],
            project["province"],
            project["kind"],
            project["description"],
            project["start_date"],
            project["goal"],
            entry["entry_date"],
            entry["entry_type"],
            f"{entry['lat']:.4f}, {entry['lon']:.4f}",
            entry["people_served"],
            entry["employees"],
            entry["hours"],
            entry["revenue"],
            entry["note"],
            person_cell(entry["recorded_by"]),
            entry["review_status"],
            person_cell(entry["reviewed_by"]),
            entry["reviewed_at"],
            photo_cell(photos[0]),
            photo_cell(photos[1]) if len(photos) > 1 else None,
        ])
    return rows


UNNORMALIZED_HEADERS = [
    "Project", "Pillar", "Community", "Province", "Kind", "Description",
    "Start Date", "Self-Sustaining Goal", "Entry Date", "Entry Type",
    "Location", "People Served", "Employees", "Hours Worked",
    "Monthly Revenue", "Note", "Recorded By", "Review Status",
    "Reviewed By", "Reviewed At", "Photo 1", "Photo 2",
]

FIRST_NF_HEADERS = [
    "Project", "Pillar", "Community", "Province", "Kind", "Description",
    "Start Date", "Self-Sustaining Goal", "Entry Date", "Entry Type",
    "Latitude", "Longitude", "People Served", "Employees", "Hours Worked",
    "Monthly Revenue", "Note", "Recorded By Email", "Recorded By Name",
    "Recorded By Role", "Review Status", "Reviewed By Email",
    "Reviewed By Name", "Reviewed At", "Photo Number", "Photo File",
    "Consent Name", "Consent Date", "Is Child", "Guardian Name",
]


# Expand repeating groups into rows to show the first normal form step.
def first_nf_rows():
    rows = []
    for entry in ENTRIES:
        project = project_by_name(entry["project"])
        recorder = staff_by_email(entry["recorded_by"])
        reviewer = staff_by_email(entry["reviewed_by"])
        for number, photo in enumerate(entry["photos"], start=1):
            rows.append([
                project["name"],
                project["pillar"],
                project["community"],
                project["province"],
                project["kind"],
                project["description"],
                project["start_date"],
                project["goal"],
                entry["entry_date"],
                entry["entry_type"],
                entry["lat"],
                entry["lon"],
                entry["people_served"],
                entry["employees"],
                entry["hours"],
                entry["revenue"],
                entry["note"],
                recorder["email"],
                recorder["name"],
                recorder["role"],
                entry["review_status"],
                reviewer["email"] if reviewer else None,
                reviewer["name"] if reviewer else None,
                entry["reviewed_at"],
                number,
                photo["file"],
                photo["consent_name"],
                photo["consent_date"],
                photo["is_child"],
                photo["guardian"],
            ])
    return rows


# Handles unique projects.
def unique_projects():
    rows = []
    seen = set()
    for entry in ENTRIES:
        project = project_by_name(entry["project"])
        if project["name"] in seen:
            continue
        seen.add(project["name"])
        rows.append(project)
    return rows


# Handles unique communities.
def unique_communities():
    rows = []
    seen = set()
    for project in unique_projects():
        if project["community"] in seen:
            continue
        seen.add(project["community"])
        rows.append(project)
    return rows


# Handles style title.
def style_title(ws, cell):
    ws[cell] = TITLE
    ws[cell].font = TITLE_FONT


# Applies widths.
def apply_widths(ws, widths, start=1):
    for index, width in enumerate(widths, start=start):
        ws.column_dimensions[get_column_letter(index)].width = width


# Handles paint.
def paint(cell, header=False, pk=False):
    cell.alignment = WRAP
    cell.border = THIN
    if header:
        cell.font = HEADER_FONT
        cell.fill = PK_FILL if pk else HEADER_FILL


# Handles write grid.
def write_grid(ws, row, col, headers, data, pk_headers):
    for offset, header in enumerate(headers):
        cell = ws.cell(row, col + offset, header)
        paint(cell, header=True, pk=header in pk_headers)
    for r_index, record in enumerate(data):
        for c_index, value in enumerate(record):
            cell = ws.cell(row + 1 + r_index, col + c_index, value)
            paint(cell)
            if isinstance(value, datetime):
                cell.number_format = "YYYY-MM-DD HH:MM"
            elif isinstance(value, date):
                cell.number_format = "YYYY-MM-DD"
            elif isinstance(value, float):
                cell.number_format = "0.0000"
    return row + 1 + len(data)


# Handles write stacked table.
def write_stacked_table(ws, row, title, headers, data, pk_headers, id_header=None):
    """Write a table starting at column B, matching the class sheets.

    Surrogate ids occupy column A on the last sheet only.
    """
    ws.cell(row, 2, title).font = SECTION_FONT
    header_row = row + 1
    if id_header:
        cell = ws.cell(header_row, 1, id_header)
        paint(cell, header=True, pk=True)
        for offset, id_value in enumerate(range(1, len(data) + 1), start=1):
            cell = ws.cell(header_row + offset, 1, id_value)
            paint(cell)
    write_grid(ws, header_row, 2, headers, data, pk_headers)
    return header_row + 1 + len(data) + 2


# Handles write note.
def write_note(ws, row, label, lines):
    ws.cell(row, 1, label).font = LABEL_FONT
    for offset, line in enumerate(lines):
        cell = ws.cell(row + 1 + offset, 1, line)
        cell.alignment = Alignment(wrap_text=False, vertical="center")
        ws.merge_cells(start_row=row + 1 + offset, start_column=1, end_row=row + 1 + offset, end_column=14)
    return row + 1 + len(lines)


# Handles stamp.
def stamp(value):
    return value.strftime("%Y-%m-%d %H:%M")


# Handles two slots.
def two_slots(items, fmt):
    if len(items) > 2:
        raise ValueError("This pass shows at most two repeating values")
    first = fmt(items[0]) if items else None
    second = fmt(items[1]) if len(items) > 1 else None
    return first, second


# Handles section grid.
def section_grid(ws, row, title, headers, data, pk_headers):
    ws.cell(row, 1, title).font = SECTION_FONT
    return write_grid(ws, row + 1, 1, headers, data, pk_headers)


# Handles note blocks.
def note_blocks(ws, row, blocks):
    for label, lines in blocks:
        row = write_note(ws, row, label, lines) + 1
    return row


# Groups heading.
def group_heading(ws, row, text):
    ws.cell(row, 2, text).font = TITLE_FONT
    return row + 2


# Handles prospect single.
def prospect_single(include_owner):
    headers = [
        "Email", "Prospect Name", "Prospect Kind", "Contact Name", "Relationship", "Source",
        "Message", "Source Page", "University Program", "Organization", "Org Role", "Country", "Phone",
        "Giving Range", "Estimated Amount", "Currency", "Interest Target", "Owner Email",
    ]
    if include_owner:
        headers += ["Owner Name", "Owner Role"]
    headers += ["Next Follow-Up", "Consent To Contact", "Newsletter"]
    rows = []
    for prospect in PROSPECTS:
        owner = staff_by_email(prospect["owner"])
        row = [
            prospect["email"], prospect["name"], prospect["kind"], prospect["contact_name"],
            prospect["relationship"], prospect["source"], prospect["message"], prospect["source_page"],
            prospect["university_program"], prospect["organization"], prospect["org_role"],
            prospect["country"], prospect["phone"], prospect["giving_range"], prospect["estimated"],
            prospect["currency"], prospect["interest"], prospect["owner"],
        ]
        if include_owner:
            row += [owner["name"], owner["role"]]
        row += [prospect["next_follow_up"], prospect["consent"], prospect["newsletter"]]
        rows.append(row)
    return headers, rows


# Handles prospect unf rows.
def prospect_unf_rows():
    rows = []
    for prospect in PROSPECTS:
        owner = staff_by_email(prospect["owner"])
        pillar_1, pillar_2 = two_slots(prospect["pillars"], lambda item: item)
        support_1, support_2 = two_slots(prospect["supports"], lambda item: item)
        note_1, note_2 = two_slots(
            prospect["notes"],
            lambda item: f"{item['author']} | {item['text']} | {stamp(item['at'])}",
        )
        status_1, status_2 = two_slots(
            prospect["statuses"],
            lambda item: f"{item['name']} | {stamp(item['at'])}",
        )
        rows.append([
            prospect["email"], prospect["name"], prospect["kind"], prospect["contact_name"],
            prospect["relationship"], prospect["source"], prospect["message"], prospect["source_page"],
            prospect["university_program"], prospect["organization"], prospect["org_role"],
            prospect["country"], prospect["phone"], pillar_1, pillar_2, support_1, support_2,
            prospect["giving_range"], prospect["estimated"], prospect["currency"], prospect["interest"],
            prospect["owner"], owner["name"], owner["role"], prospect["next_follow_up"],
            prospect["consent"], prospect["newsletter"], note_1, note_2, status_1, status_2,
        ])
    return rows


PROSPECT_UNF_HEADERS = [
    "Email", "Prospect Name", "Prospect Kind", "Contact Name", "Relationship", "Source",
    "Message", "Source Page", "University Program", "Organization", "Org Role", "Country", "Phone",
    "Pillar 1", "Pillar 2", "Support 1", "Support 2", "Giving Range", "Estimated Amount", "Currency",
    "Interest Target", "Owner Email", "Owner Name", "Owner Role", "Next Follow-Up",
    "Consent To Contact", "Newsletter", "Note 1", "Note 2", "Status 1", "Status 2",
]


# Handles pillar rows.
def pillar_rows():
    return [[prospect["email"], pillar] for prospect in PROSPECTS for pillar in prospect["pillars"]]


# Handles support rows.
def support_rows():
    return [[prospect["email"], support] for prospect in PROSPECTS for support in prospect["supports"]]


# Handles note rows.
def note_rows():
    return [
        [prospect["email"], note["at"], note["author"], note["text"]]
        for prospect in PROSPECTS for note in prospect["notes"]
    ]


# Handles status rows.
def status_rows():
    return [
        [prospect["email"], status["at"], status["name"]]
        for prospect in PROSPECTS for status in prospect["statuses"]
    ]


# Handles login unf rows.
def login_unf_rows():
    rows = []
    for email, attempts in LOGINS:
        person = staff_by_email(email)
        first, second = two_slots(
            attempts,
            lambda item: f"{stamp(item[0])} | {item[1]} | {item[2]}",
        )
        rows.append([
            email, person["name"], person["role"], person["active"],
            person["password_set"], person["mfa"], first, second,
        ])
    return rows


LOGIN_UNF_HEADERS = [
    "Email", "Name", "Role", "Active", "Password Set", "MFA Enrolled", "Login 1", "Login 2",
]


# Handles login nf rows.
def login_nf_rows():
    rows = []
    for email, attempts in LOGINS:
        person = staff_by_email(email)
        for when, result, ip in attempts:
            rows.append([
                email, person["name"], person["role"], person["active"],
                person["password_set"], person["mfa"], when, result, ip,
            ])
    return rows


LOGIN_NF_HEADERS = [
    "Email", "Name", "Role", "Active", "Password Set", "MFA Enrolled",
    "Login Time", "Result", "IP Address",
]


# Handles staff account rows.
def staff_account_rows():
    return [[
        person["email"], person["name"], person["role"], person["active"],
        person["password_set"], person["mfa"],
    ] for person in STAFF]


STAFF_HEADERS = ["Email", "Name", "Role", "Active", "Password Set", "MFA Enrolled"]


# Handles login attempt rows.
def login_attempt_rows():
    return [[email, when, result, ip] for email, attempts in LOGINS for when, result, ip in attempts]


# Handles block cell.
def block_cell(block):
    parts = [str(block["order"]), block["type"]]
    for key in ("heading", "text", "photo", "caption", "button_label", "button_link", "record_type"):
        if block.get(key):
            parts.append(str(block[key]))
    return " | ".join(parts)


# Handles version cell.
def version_cell(version):
    blocks = "; ".join(block_cell(block) for block in version["blocks"])
    return f"{version['n']} | {version['by']} | {stamp(version['at'])} | {version['note']} | {blocks}"


# Handles page unf rows.
def page_unf_rows():
    rows = []
    for page in PAGES:
        first, second = two_slots(page["versions"], version_cell)
        rows.append([page["slug"], page["name"], page["kind"], page["published"], first, second])
    return rows


PAGE_UNF_HEADERS = [
    "Page Slug", "Page Name", "Page Kind", "Published Version", "Version 1", "Version 2",
]
PAGE_HEADERS = ["Page Slug", "Page Name", "Page Kind", "Published Version"]
VERSION_HEADERS = ["Page Slug", "Version Number", "Saved By Email", "Saved At", "Change Note"]
BLOCK_HEADERS = [
    "Page Slug", "Version Number", "Block Order", "Block Type", "Heading", "Text",
    "Photo File", "Caption", "Button Label", "Button Link", "Record Type",
]


# Handles page rows.
def page_rows():
    return [[page["slug"], page["name"], page["kind"], page["published"]] for page in PAGES]


# Handles page version rows.
def page_version_rows():
    return [
        [page["slug"], version["n"], version["by"], version["at"], version["note"]]
        for page in PAGES for version in page["versions"]
    ]


# Handles block rows.
def block_rows():
    rows = []
    for page in PAGES:
        for version in page["versions"]:
            for block in version["blocks"]:
                rows.append([
                    page["slug"], version["n"], block["order"], block["type"],
                    block.get("heading"), block.get("text"), block.get("photo"), block.get("caption"),
                    block.get("button_label"), block.get("button_link"), block.get("record_type"),
                ])
    return rows


# Handles widen.
def widen(ws, count=36, width=24):
    for index in range(1, count + 1):
        ws.column_dimensions[get_column_letter(index)].width = width


# Create the workbook tabs and write the tables in normalization order.
def build():
    nf_rows = first_nf_rows()
    wb = Workbook()
    prospect_headers, prospect_with_owner = prospect_single(True)
    prospect_headers_3, prospect_without_owner = prospect_single(False)

    unf = wb.active
    unf.title = "Unnormalized Data"
    style_title(unf, "A1")
    row = section_grid(unf, 3, "Field results", UNNORMALIZED_HEADERS, unnormalized_rows(), set())
    row = section_grid(unf, row + 2, "Prospects", PROSPECT_UNF_HEADERS, prospect_unf_rows(), set())
    row = section_grid(unf, row + 2, "Logins", LOGIN_UNF_HEADERS, login_unf_rows(), set())
    section_grid(unf, row + 2, "Pages", PAGE_UNF_HEADERS, page_unf_rows(), set())
    widen(unf)

    first = wb.create_sheet("1st Normal Form")
    style_title(first, "A1")
    row = section_grid(first, 3, "Field results", FIRST_NF_HEADERS, nf_rows, set())
    row = section_grid(first, row + 2, "Prospects", prospect_headers, prospect_with_owner, set())
    row = section_grid(first, row + 2, "Prospect pillars", ["Email", "Pillar"], pillar_rows(), set())
    row = section_grid(first, row + 2, "Prospect support", ["Email", "Support Type"], support_rows(), set())
    row = section_grid(first, row + 2, "Prospect notes", ["Email", "Note At", "Note Author", "Note Text"], note_rows(), set())
    row = section_grid(first, row + 2, "Prospect status history", ["Email", "Status At", "Status Name"], status_rows(), set())
    row = section_grid(first, row + 2, "Logins", LOGIN_NF_HEADERS, login_nf_rows(), set())
    row = section_grid(first, row + 2, "Pages", PAGE_HEADERS, page_rows(), set())
    row = section_grid(first, row + 2, "Page versions", VERSION_HEADERS, page_version_rows(), set())
    section_grid(first, row + 2, "Blocks", BLOCK_HEADERS, block_rows(), set())
    widen(first, width=28)

    primary = wb.create_sheet("Primary Key")
    style_title(primary, "A1")
    row = section_grid(primary, 3, "Field results", FIRST_NF_HEADERS, nf_rows, {"Project", "Entry Date", "Photo Number"})
    row = note_blocks(primary, row + 1, [
        ("PrimaryKey", [PK]),
        ("Assumption", ["One entry per project per day. A second entry that day adds Entry Number to this key."]),
    ])
    row = section_grid(primary, row, "Prospects", prospect_headers, prospect_with_owner, {"Email"})
    row = section_grid(primary, row + 2, "Prospect pillars", ["Email", "Pillar"], pillar_rows(), {"Email", "Pillar"})
    row = section_grid(primary, row + 2, "Prospect support", ["Email", "Support Type"], support_rows(), {"Email", "Support Type"})
    row = section_grid(primary, row + 2, "Prospect notes", ["Email", "Note At", "Note Author", "Note Text"], note_rows(), {"Email", "Note At"})
    row = section_grid(primary, row + 2, "Prospect status history", ["Email", "Status At", "Status Name"], status_rows(), {"Email", "Status At"})
    row = note_blocks(primary, row + 1, [
        ("PrimaryKey", [
            "Email",
            "Email, Pillar",
            "Email, Support Type",
            "Email, Note At",
            "Email, Status At",
        ]),
        ("Assumption", ["Pillars, support types, notes, and status changes are separate repeating groups, so their rows are not crossed together."]),
    ])
    row = section_grid(primary, row, "Logins", LOGIN_NF_HEADERS, login_nf_rows(), {"Email", "Login Time"})
    row = note_blocks(primary, row + 1, [
        ("PrimaryKey", ["Email, Login Time"]),
        ("Assumption", ["One login attempt per staff email per timestamp."]),
    ])
    row = section_grid(primary, row, "Pages", PAGE_HEADERS, page_rows(), {"Page Slug"})
    row = section_grid(primary, row + 2, "Page versions", VERSION_HEADERS, page_version_rows(), {"Page Slug", "Version Number"})
    row = section_grid(primary, row + 2, "Blocks", BLOCK_HEADERS, block_rows(), {"Page Slug", "Version Number", "Block Order"})
    note_blocks(primary, row + 1, [
        ("PrimaryKey", [
            "Page Slug",
            "Page Slug, Version Number",
            "Page Slug, Version Number, Block Order",
        ]),
        ("Assumption", ["Template pages have no versions. Each save of a block page adds the next version and keeps the older blocks."]),
    ])
    widen(primary, width=28)

    deps = wb.create_sheet("Dependencies")
    style_title(deps, "A1")
    row = section_grid(deps, 3, "Field results", FIRST_NF_HEADERS, nf_rows, {"Project", "Entry Date", "Photo Number"})
    row = note_blocks(deps, row + 1, [
        ("PrimaryKey", [PK]),
        ("Partial Dependencies", PARTIAL),
        ("Transitive dependencies", TRANSITIVE),
    ])
    row = section_grid(deps, row, "Prospects", prospect_headers, prospect_with_owner, {"Email"})
    row = note_blocks(deps, row + 1, [
        ("PrimaryKey", ["Email; Email, Pillar; Email, Support Type; Email, Note At; Email, Status At"]),
        ("Partial Dependencies", PROSPECT_PARTIAL),
        ("Transitive dependencies", PROSPECT_TRANSITIVE),
        ("Calculated, not stored", PROSPECT_CALCULATED),
    ])
    row = section_grid(deps, row, "Logins", LOGIN_NF_HEADERS, login_nf_rows(), {"Email", "Login Time"})
    row = note_blocks(deps, row + 1, [
        ("PrimaryKey", ["Email, Login Time"]),
        ("Partial Dependencies", LOGIN_PARTIAL),
        ("Transitive dependencies", ["NONE"]),
        ("Calculated, not stored", LOGIN_CALCULATED),
    ])
    row = section_grid(deps, row, "Pages", PAGE_HEADERS, page_rows(), {"Page Slug"})
    note_blocks(deps, row + 1, [
        ("PrimaryKey", ["Page Slug; Page Slug, Version Number; Page Slug, Version Number, Block Order"]),
        ("Partial Dependencies", PAGE_PARTIAL),
        ("Transitive dependencies", ["NONE"]),
        ("Calculated, not stored", PAGE_CALCULATED),
    ])
    widen(deps, width=28)

    project_headers = [
        "Project", "Pillar", "Community", "Province", "Kind", "Description",
        "Start Date", "Self-Sustaining Goal",
    ]
    project_rows = [[
        project["name"], project["pillar"], project["community"], project["province"],
        project["kind"], project["description"], project["start_date"], project["goal"],
    ] for project in unique_projects()]

    entry_headers_2 = [
        "Project", "Entry Date", "Entry Type", "Latitude", "Longitude",
        "People Served", "Employees", "Hours Worked", "Monthly Revenue", "Note",
        "Recorded By Email", "Recorded By Name", "Recorded By Role",
        "Review Status", "Reviewed By Email", "Reviewed By Name", "Reviewed At",
    ]
    entry_rows_2 = []
    seen_entries = set()
    for row in nf_rows:
        key = (row[0], row[8])
        if key in seen_entries:
            continue
        seen_entries.add(key)
        entry_rows_2.append([
            row[0], row[8], row[9], row[10], row[11], row[12], row[13], row[14],
            row[15], row[16], row[17], row[18], row[19], row[20], row[21], row[22], row[23],
        ])

    photo_headers = [
        "Project", "Entry Date", "Photo Number", "Photo File", "Consent Name",
        "Consent Date", "Is Child", "Guardian Name",
    ]
    photo_rows = [[row[0], row[8], row[24], row[25], row[26], row[27], row[28], row[29]] for row in nf_rows]

    second = wb.create_sheet("2nd normal form")
    style_title(second, "B1")
    row = group_heading(second, 3, "Field results")
    row = write_stacked_table(second, row, "Project", project_headers, project_rows, {"Project"})
    row = write_stacked_table(
        second, row, "FieldEntry", entry_headers_2, entry_rows_2, {"Project", "Entry Date"},
    )
    row = write_stacked_table(
        second, row, "EntryPhoto", photo_headers, photo_rows,
        {"Project", "Entry Date", "Photo Number"},
    )
    row = group_heading(second, row, "Prospects")
    row = write_stacked_table(second, row, "Prospect", prospect_headers, prospect_with_owner, {"Email"})
    row = write_stacked_table(second, row, "ProspectPillar", ["Email", "Pillar"], pillar_rows(), {"Email", "Pillar"})
    row = write_stacked_table(second, row, "ProspectSupport", ["Email", "Support Type"], support_rows(), {"Email", "Support Type"})
    row = write_stacked_table(
        second, row, "ProspectNote",
        ["Email", "Note At", "Note Author", "Note Text"], note_rows(), {"Email", "Note At"},
    )
    row = write_stacked_table(
        second, row, "StatusChange",
        ["Email", "Status At", "Status Name"], status_rows(), {"Email", "Status At"},
    )
    row = group_heading(second, row, "Logins")
    row = write_stacked_table(second, row, "Staff", STAFF_HEADERS, staff_account_rows(), {"Email"})
    row = write_stacked_table(
        second, row, "LoginAttempt",
        ["Email", "Login Time", "Result", "IP Address"], login_attempt_rows(), {"Email", "Login Time"},
    )
    row = group_heading(second, row, "Pages")
    row = write_stacked_table(
        second, row, "Page",
        ["Page Slug", "Page Name", "Page Kind", "Published Version"], page_rows(), {"Page Slug"},
    )
    row = write_stacked_table(
        second, row, "PageVersion", VERSION_HEADERS, page_version_rows(), {"Page Slug", "Version Number"},
    )
    write_stacked_table(
        second, row, "Block", BLOCK_HEADERS, block_rows(),
        {"Page Slug", "Version Number", "Block Order"},
    )
    second.column_dimensions["A"].width = 3
    apply_widths(second, [36, 28, 24, 22, 18, 46, 18, 44, 36, 20, 18, 22, 36, 20, 18, 36, 18, 16], start=2)

    community_headers = ["Community", "Province"]
    community_rows = [[item["community"], item["province"]] for item in unique_communities()]
    project_headers_3 = [
        "Project", "Pillar", "Community", "Kind", "Description", "Start Date", "Self-Sustaining Goal",
    ]
    project_rows_3 = [[
        project["name"], project["pillar"], project["community"], project["kind"],
        project["description"], project["start_date"], project["goal"],
    ] for project in unique_projects()]
    entry_headers_3 = [
        "Project", "Entry Date", "Entry Type", "Latitude", "Longitude",
        "People Served", "Employees", "Hours Worked", "Monthly Revenue", "Note",
        "Recorded By Email", "Review Status", "Reviewed By Email", "Reviewed At",
    ]
    entry_rows_3 = [[
        item[0], item[1], item[2], item[3], item[4], item[5], item[6], item[7],
        item[8], item[9], item[10], item[13], item[14], item[16],
    ] for item in entry_rows_2]

    third = wb.create_sheet("3rd Normal Form")
    style_title(third, "B1")
    row = group_heading(third, 3, "Field results")
    row = write_stacked_table(third, row, "Community", community_headers, community_rows, {"Community"})
    row = write_stacked_table(third, row, "Project", project_headers_3, project_rows_3, {"Project"})
    row = write_stacked_table(third, row, "Staff", STAFF_HEADERS, staff_account_rows(), {"Email"})
    row = write_stacked_table(
        third, row, "FieldEntry", entry_headers_3, entry_rows_3, {"Project", "Entry Date"},
    )
    row = write_stacked_table(
        third, row, "EntryPhoto", photo_headers, photo_rows,
        {"Project", "Entry Date", "Photo Number"},
    )
    row = group_heading(third, row, "Prospects")
    row = write_stacked_table(third, row, "Prospect", prospect_headers_3, prospect_without_owner, {"Email"})
    row = write_stacked_table(third, row, "ProspectPillar", ["Email", "Pillar"], pillar_rows(), {"Email", "Pillar"})
    row = write_stacked_table(third, row, "ProspectSupport", ["Email", "Support Type"], support_rows(), {"Email", "Support Type"})
    row = write_stacked_table(
        third, row, "ProspectNote",
        ["Email", "Note At", "Note Author", "Note Text"], note_rows(), {"Email", "Note At"},
    )
    row = write_stacked_table(
        third, row, "StatusChange",
        ["Email", "Status At", "Status Name"], status_rows(), {"Email", "Status At"},
    )
    row = group_heading(third, row, "Logins")
    row = write_stacked_table(
        third, row, "LoginAttempt",
        ["Email", "Login Time", "Result", "IP Address"], login_attempt_rows(), {"Email", "Login Time"},
    )
    row = group_heading(third, row, "Pages")
    row = write_stacked_table(
        third, row, "Page",
        ["Page Slug", "Page Name", "Page Kind", "Published Version"], page_rows(), {"Page Slug"},
    )
    row = write_stacked_table(
        third, row, "PageVersion", VERSION_HEADERS, page_version_rows(), {"Page Slug", "Version Number"},
    )
    write_stacked_table(
        third, row, "Block", BLOCK_HEADERS, block_rows(),
        {"Page Slug", "Version Number", "Block Order"},
    )
    third.column_dimensions["A"].width = 3
    apply_widths(third, [36, 28, 24, 22, 18, 55, 18, 44, 36, 20, 18, 22, 36, 20, 18], start=2)

    with_ids = wb.create_sheet("3rd normal w ID's")
    style_title(with_ids, "B1")
    row = group_heading(with_ids, 3, "Field results")
    row = write_stacked_table(
        with_ids, row, "Community", community_headers, community_rows, {"Community"},
        id_header="CommunityID",
    )
    row = write_stacked_table(
        with_ids, row, "Project", project_headers_3, project_rows_3, {"Project"},
        id_header="ProjectID",
    )
    row = write_stacked_table(
        with_ids, row, "Staff", STAFF_HEADERS, staff_account_rows(), {"Email"},
        id_header="StaffID",
    )
    row = write_stacked_table(
        with_ids, row, "FieldEntry", entry_headers_3, entry_rows_3, {"Project", "Entry Date"},
        id_header="EntryID",
    )
    row = write_stacked_table(
        with_ids, row, "EntryPhoto", photo_headers, photo_rows,
        {"Project", "Entry Date", "Photo Number"},
        id_header="PhotoID",
    )
    row = group_heading(with_ids, row, "Prospects")
    row = write_stacked_table(
        with_ids, row, "Prospect", prospect_headers_3, prospect_without_owner, {"Email"},
        id_header="ProspectID",
    )
    row = write_stacked_table(
        with_ids, row, "ProspectPillar", ["Email", "Pillar"], pillar_rows(), {"Email", "Pillar"},
        id_header="ProspectPillarID",
    )
    row = write_stacked_table(
        with_ids, row, "ProspectSupport", ["Email", "Support Type"], support_rows(), {"Email", "Support Type"},
        id_header="ProspectSupportID",
    )
    row = write_stacked_table(
        with_ids, row, "ProspectNote",
        ["Email", "Note At", "Note Author", "Note Text"], note_rows(), {"Email", "Note At"},
        id_header="NoteID",
    )
    row = write_stacked_table(
        with_ids, row, "StatusChange",
        ["Email", "Status At", "Status Name"], status_rows(), {"Email", "Status At"},
        id_header="StatusChangeID",
    )
    row = group_heading(with_ids, row, "Logins")
    row = write_stacked_table(
        with_ids, row, "LoginAttempt",
        ["Email", "Login Time", "Result", "IP Address"], login_attempt_rows(), {"Email", "Login Time"},
        id_header="LoginID",
    )
    row = group_heading(with_ids, row, "Pages")
    row = write_stacked_table(
        with_ids, row, "Page",
        ["Page Slug", "Page Name", "Page Kind", "Published Version"], page_rows(), {"Page Slug"},
        id_header="PageID",
    )
    row = write_stacked_table(
        with_ids, row, "PageVersion", VERSION_HEADERS, page_version_rows(),
        {"Page Slug", "Version Number"},
        id_header="PageVersionID",
    )
    write_stacked_table(
        with_ids, row, "Block", BLOCK_HEADERS, block_rows(),
        {"Page Slug", "Version Number", "Block Order"},
        id_header="BlockID",
    )
    with_ids.column_dimensions["A"].width = 20
    apply_widths(with_ids, [36, 28, 24, 22, 18, 55, 18, 44, 36, 20, 18, 22, 36, 20, 18], start=2)

    for ws in wb.worksheets:
        ws.page_setup.orientation = "landscape"
        ws.page_setup.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.page_setup.paperSize = ws.PAPERSIZE_TABLOID
        ws.sheet_view.zoomScale = 110
        ws.oddHeader.left.text = TITLE

    wb.save(OUT)


if __name__ == "__main__":
    build()
    print(OUT)

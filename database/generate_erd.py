# Draws the database diagram, including which fields identify records and how tables connect.
"""Draw the SRCA ERD with crow's-foot connectors, matching the film-rental style."""

from math import hypot
from pathlib import Path

OUT = Path(__file__).with_name("SRCA-ERD.html")

INK = "#222"
MUTED = "#666"
HEADER = "#3d4a5c"
CLUSTER = "#c8c8c8"
PILL = "#5a5a5a"
LINE = "#1a1a1a"


# Escapes text before the ERD generator inserts it into SVG markup.
def esc(text):
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


# Draws a labeled database table and its fields in the ERD SVG.
def table(x, y, name, cols, width=210, row_h=16, header_h=24):
    height = header_h + 8 + row_h * len(cols)
    rows = []
    for i, (kind, col) in enumerate(cols):
        cy = y + header_h + 6 + i * row_h + 11
        if kind:
            fill = "#2b2b2b" if kind == "PK" else "#6b6b6b"
            rows.append(
                f'<rect x="{x + 8}" y="{cy - 10}" width="22" height="12" rx="2" fill="{fill}"/>'
                f'<text x="{x + 19}" y="{cy - 1}" text-anchor="middle" fill="#fff" '
                f'font-size="8" font-weight="700" font-family="system-ui,sans-serif">{kind}</text>'
                f'<text x="{x + 36}" y="{cy - 1}" font-size="11" font-family="system-ui,sans-serif">{esc(col)}</text>'
            )
        else:
            rows.append(
                f'<text x="{x + 12}" y="{cy - 1}" font-size="11" font-family="system-ui,sans-serif">{esc(col)}</text>'
            )
        if i == 0 or (i > 0 and cols[i][0] and not cols[i - 1][0]):
            rows.append(
                f'<line x1="{x}" y1="{y + header_h + 4 + i * row_h}" x2="{x + width}" '
                f'y2="{y + header_h + 4 + i * row_h}" stroke="#ddd"/>'
            )
    body = "\n".join(rows)
    svg = f'''
    <g>
      <rect x="{x}" y="{y}" width="{width}" height="{height}" fill="#fff" stroke="{INK}"/>
      <rect x="{x}" y="{y}" width="{width}" height="{header_h}" fill="{HEADER}"/>
      <text x="{x + width / 2}" y="{y + 16}" text-anchor="middle" fill="#fff" font-size="13"
            font-weight="600" font-family="system-ui,sans-serif">{esc(name)}</text>
      {body}
    </g>'''
    return svg, {
        "x": x,
        "y": y,
        "w": width,
        "h": height,
        "cx": x + width / 2,
        "cy": y + height / 2,
        "l": (x, y + height / 2),
        "r": (x + width, y + height / 2),
        "t": (x + width / 2, y),
        "b": (x + width / 2, y + height),
    }


# Draws a grouped boundary and heading in the ERD SVG.
def cluster(x, y, w, h, title):
    tw = 8 * len(title) + 28
    return f'''
    <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="16" fill="none" stroke="{CLUSTER}" stroke-width="2"/>
    <rect x="{x + 18}" y="{y - 12}" width="{tw}" height="24" rx="8" fill="{PILL}"/>
    <text x="{x + 18 + tw / 2}" y="{y + 5}" text-anchor="middle" fill="#fff" font-size="12"
          font-weight="600" font-family="system-ui,sans-serif">{esc(title)}</text>'''


def unit(x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    length = hypot(dx, dy) or 1
    return dx / length, dy / length


# Draws the crow's-foot endpoint used to show relationship cardinality.
def crow_foot(x, y, ux, uy, optional=True):
    """Crow's foot on the many table. (ux,uy) points away from that table along the line."""
    px, py = -uy * 7, ux * 7
    back_x, back_y = x + ux * 12, y + uy * 12
    parts = [
        f'<line x1="{x}" y1="{y}" x2="{back_x + px}" y2="{back_y + py}" stroke="{LINE}" stroke-width="1.5"/>',
        f'<line x1="{x}" y1="{y}" x2="{back_x}" y2="{back_y}" stroke="{LINE}" stroke-width="1.5"/>',
        f'<line x1="{x}" y1="{y}" x2="{back_x - px}" y2="{back_y - py}" stroke="{LINE}" stroke-width="1.5"/>',
    ]
    if optional:
        cx, cy = x + ux * 20, y + uy * 20
        parts.append(
            f'<circle cx="{cx}" cy="{cy}" r="4.5" fill="#fff" stroke="{LINE}" stroke-width="1.5"/>'
        )
        end = (x + ux * 28, y + uy * 28)
    else:
        end = (x + ux * 16, y + uy * 16)
    return "".join(parts), end


# Draws the single-record bar used at a one-to-many relationship endpoint.
def one_bar(x, y, ux, uy):
    """Single bar at the 'one' end. (ux,uy) points along the line AWAY from the one table."""
    px, py = -uy, ux
    bx, by = x + ux * 8, y + uy * 8
    return (
        f'<line x1="{bx + px * 7}" y1="{by + py * 7}" x2="{bx - px * 7}" y2="{by - py * 7}" '
        f'stroke="{LINE}" stroke-width="1.6"/>'
    ), (x + ux * 12, y + uy * 12)


# Draw a relationship line and place cardinality and optionality markers at its endpoints.
def rel(p1, p2, many_at="end", optional=True, dashed=False, via=None, caption=""):
    """p1 is the one-side table edge. p2 is the many-side table edge."""
    points = [p1] + (via or []) + [p2]
    if many_at == "start":
        one_pt, many_pt = points[-1], points[0]
        one_next, many_next = points[-2], points[1]
    else:
        one_pt, many_pt = points[0], points[-1]
        one_next, many_next = points[1], points[-2]

    ux_m, uy_m = unit(many_pt[0], many_pt[1], many_next[0], many_next[1])
    ux_o, uy_o = unit(one_pt[0], one_pt[1], one_next[0], one_next[1])
    crow, many_inner = crow_foot(many_pt[0], many_pt[1], ux_m, uy_m, optional=optional)
    bar, one_inner = one_bar(one_pt[0], one_pt[1], ux_o, uy_o)

    if many_at == "start":
        inner = [many_inner] + points[1:-1] + [one_inner]
    else:
        inner = [one_inner] + points[1:-1] + [many_inner]

    d = f"M {inner[0][0]:.1f} {inner[0][1]:.1f} " + " ".join(
        f"L {x:.1f} {y:.1f}" for x, y in inner[1:]
    )
    dash = ' stroke-dasharray="6 4"' if dashed else ""
    one_lab = (
        f'<text x="{one_inner[0] + ux_o * 14:.1f}" y="{one_inner[1] + uy_o * 14 - 6:.1f}" '
        f'font-size="11" fill="{MUTED}" font-family="system-ui,sans-serif">1</text>'
    )
    many_lab = (
        f'<text x="{many_inner[0] + ux_m * 8:.1f}" y="{many_inner[1] + uy_m * 8 - 6:.1f}" '
        f'font-size="11" fill="{MUTED}" font-family="system-ui,sans-serif">0..*</text>'
    )
    cap = ""
    if caption:
        mid = inner[len(inner) // 2]
        cap = (
            f'<text x="{mid[0]:.1f}" y="{mid[1] - 8:.1f}" text-anchor="middle" font-size="11" '
            f'fill="{MUTED}" font-family="system-ui,sans-serif">{esc(caption)}</text>'
        )
    return f'<path d="{d}" fill="none" stroke="{LINE}" stroke-width="1.3"{dash}/>{crow}{bar}{one_lab}{many_lab}{cap}'


# Creates the requested database or workbook artifact from the project's source data.
def build():
    parts = []
    parts.append(cluster(24, 56, 980, 520, "Communities and work"))
    parts.append(cluster(1024, 56, 752, 300, "People"))
    parts.append(cluster(1024, 372, 752, 620, "Prospects"))
    parts.append(cluster(24, 596, 980, 396, "Pages"))

    community, C = table(48, 120, "community", [
        ("PK", "community_id"),
        ("", "community"),
        ("", "province"),
    ], width=190)

    project, P = table(360, 100, "project", [
        ("PK", "project_id"),
        ("FK", "community_id"),
        ("", "project"),
        ("", "pillar"),
        ("", "kind"),
        ("", "description"),
        ("", "start_date"),
        ("", "self_sustaining_goal"),
    ], width=220)

    field, F = table(720, 88, "field_entry", [
        ("PK", "entry_id"),
        ("FK", "project_id"),
        ("FK", "recorded_by"),
        ("FK", "reviewed_by"),
        ("", "entry_date"),
        ("", "entry_type"),
        ("", "latitude"),
        ("", "longitude"),
        ("", "people_served"),
        ("", "employees"),
        ("", "hours_worked"),
        ("", "monthly_revenue"),
        ("", "note"),
        ("", "review_status"),
        ("", "reviewed_at"),
    ], width=250)

    photo, PH = table(360, 360, "entry_photo", [
        ("PK", "photo_id"),
        ("FK", "entry_id"),
        ("", "photo_number"),
        ("", "photo_file"),
        ("", "consent_name"),
        ("", "consent_date"),
        ("", "is_child"),
        ("", "guardian_name"),
    ], width=220)

    staff, S = table(1056, 100, "staff", [
        ("PK", "staff_id"),
        ("", "email"),
        ("", "name"),
        ("", "role"),
        ("", "active"),
        ("", "password_set"),
        ("", "mfa_enrolled"),
    ], width=220)

    login, L = table(1450, 100, "login_attempt", [
        ("PK", "login_id"),
        ("FK", "staff_id"),
        ("", "login_time"),
        ("", "result"),
        ("", "ip_address"),
    ], width=220)

    prospect, PR = table(1056, 410, "prospect", [
        ("PK", "prospect_id"),
        ("FK", "owner_staff_id"),
        ("FK", "interest_project_id"),
        ("", "email"),
        ("", "prospect_name"),
        ("", "prospect_kind"),
        ("", "contact_name"),
        ("", "relationship"),
        ("", "source"),
        ("", "message"),
        ("", "source_page"),
        ("", "university_program"),
        ("", "organization"),
        ("", "org_role"),
        ("", "country"),
        ("", "phone"),
        ("", "giving_range"),
        ("", "estimated_amount"),
        ("", "currency"),
        ("", "next_follow_up"),
        ("", "consent_to_contact"),
        ("", "newsletter"),
    ], width=280, row_h=15)

    pillar, PI = table(1450, 410, "prospect_pillar", [
        ("PK", "prospect_pillar_id"),
        ("FK", "prospect_id"),
        ("", "pillar"),
    ], width=250)

    support, SU = table(1450, 510, "prospect_support", [
        ("PK", "prospect_support_id"),
        ("FK", "prospect_id"),
        ("", "support_type"),
    ], width=250)

    note, N = table(1450, 610, "prospect_note", [
        ("PK", "note_id"),
        ("FK", "prospect_id"),
        ("FK", "author_staff_id"),
        ("", "note_at"),
        ("", "note_text"),
    ], width=250)

    status, ST = table(1450, 760, "status_change", [
        ("PK", "status_change_id"),
        ("FK", "prospect_id"),
        ("", "status_name"),
        ("", "status_at"),
    ], width=250)

    page, PG = table(48, 640, "page", [
        ("PK", "page_id"),
        ("", "page_slug"),
        ("", "page_name"),
        ("", "page_kind"),
        ("", "published_version"),
    ], width=210)

    version, V = table(380, 640, "page_version", [
        ("PK", "page_version_id"),
        ("FK", "page_id"),
        ("FK", "saved_by"),
        ("", "version_number"),
        ("", "saved_at"),
        ("", "change_note"),
    ], width=230)

    block, B = table(720, 640, "block", [
        ("PK", "block_id"),
        ("FK", "page_version_id"),
        ("", "block_order"),
        ("", "block_type"),
        ("", "heading"),
        ("", "text"),
        ("", "photo_file"),
        ("", "caption"),
        ("", "button_label"),
        ("", "button_link"),
        ("", "record_type"),
    ], width=250)

    parts.extend([
        rel(C["r"], P["l"]),
        rel(P["r"], F["l"]),
        rel(F["l"], PH["r"], via=[(690, F["cy"] + 90), (690, PH["cy"])]),
        rel(S["r"], L["l"]),
        rel(PR["r"], PI["l"]),
        rel(PR["r"], SU["l"]),
        rel(PR["r"], N["l"]),
        rel(PR["r"], ST["l"]),
        rel(PG["r"], V["l"]),
        rel(V["r"], B["l"]),
        rel(S["b"], PR["t"], dashed=True, caption="owns"),
        rel(S["l"], F["r"], dashed=True, caption="recorded by",
            via=[(1008, S["cy"]), (1008, F["cy"] - 36)]),
        rel((S["x"], S["y"] + 36), V["t"], dashed=True, caption="saves",
            via=[(1008, S["y"] + 36), (1008, 586), (V["cx"], 586)]),
        rel(P["b"], (PR["x"], PR["y"] + 48), dashed=True, caption="interest",
            via=[(P["cx"], 568), (1038, 568), (1038, PR["y"] + 48)]),
    ])

    parts.extend([community, project, field, photo, staff, login, prospect, pillar, support, note, status, page, version, block])

    legend = f'''
    <rect x="24" y="1010" width="980" height="120" rx="12" fill="none" stroke="{CLUSTER}" stroke-width="2"/>
    <rect x="42" y="998" width="150" height="24" rx="8" fill="{PILL}"/>
    <text x="117" y="1015" text-anchor="middle" fill="#fff" font-size="12" font-weight="600"
          font-family="system-ui,sans-serif">Key conventions</text>
    <rect x="48" y="1040" width="22" height="12" rx="2" fill="#2b2b2b"/>
    <text x="59" y="1050" text-anchor="middle" fill="#fff" font-size="8" font-weight="700" font-family="system-ui,sans-serif">PK</text>
    <text x="78" y="1051" font-size="12" font-family="system-ui,sans-serif">Primary key</text>
    <rect x="48" y="1064" width="22" height="12" rx="2" fill="#6b6b6b"/>
    <text x="59" y="1074" text-anchor="middle" fill="#fff" font-size="8" font-weight="700" font-family="system-ui,sans-serif">FK</text>
    <text x="78" y="1075" font-size="12" font-family="system-ui,sans-serif">Foreign key</text>
    <g transform="translate(280,1046)">
      <line x1="0" y1="8" x2="70" y2="8" stroke="{LINE}"/>
      <line x1="8" y1="2" x2="8" y2="14" stroke="{LINE}" stroke-width="1.6"/>
      <line x1="70" y1="8" x2="56" y2="1" stroke="{LINE}"/>
      <line x1="70" y1="8" x2="56" y2="8" stroke="{LINE}"/>
      <line x1="70" y1="8" x2="56" y2="15" stroke="{LINE}"/>
      <circle cx="46" cy="8" r="4.5" fill="#fff" stroke="{LINE}"/>
      <text x="84" y="12" font-size="12" font-family="system-ui,sans-serif">1 to 0..*  one to many</text>
    </g>
    <g transform="translate(280,1080)">
      <line x1="0" y1="8" x2="70" y2="8" stroke="{LINE}"/>
      <line x1="8" y1="2" x2="8" y2="14" stroke="{LINE}" stroke-width="1.6"/>
      <circle cx="58" cy="8" r="4.5" fill="#fff" stroke="{LINE}"/>
      <text x="84" y="12" font-size="12" font-family="system-ui,sans-serif">1 to 0..1  one to zero or one</text>
    </g>
    <text x="700" y="1051" font-size="12" font-family="system-ui,sans-serif">Solid line  same cluster</text>
    <text x="700" y="1075" font-size="12" font-family="system-ui,sans-serif">Dashed line  staff or project across clusters</text>
    '''
    parts.append(legend)

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1800 1150" width="100%" role="img" aria-label="Solomon Rise and Care database schema" preserveAspectRatio="xMidYMin meet">
  <rect width="1800" height="1150" fill="#fff"/>
  <text x="900" y="36" text-anchor="middle" font-size="28" font-weight="700" font-family="Georgia, serif" fill="{INK}">Solomon Rise &amp; Care Database Schema</text>
  {''.join(parts)}
</svg>'''

    html = f'''<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Solomon Rise &amp; Care database schema</title>
  <style>
    body {{ margin: 0; background: #fff; }}
    .wrap {{ overflow: auto; }}
  </style>
</head>
<body>
  <div class="wrap">{svg}</div>
</body>
</html>
'''
    OUT.write_text(html)
    OUT.with_suffix(".svg").write_text(svg)
    print(OUT)
    print(OUT.with_suffix(".svg"))


if __name__ == "__main__":
    build()

from pathlib import Path
import sys

import fitz


ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / 'td-guide-captures'
INK = (0.09, 0.16, 0.25)
TEAL = (0.08, 0.37, 0.39)
PALE = (0.91, 0.96, 0.97)
LINE = (0.74, 0.82, 0.87)
REGULAR = '/System/Library/Fonts/Supplemental/Arial.ttf'
BOLD = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
FONT = fitz.Font(fontfile=REGULAR)
HEAVY = fitz.Font(fontfile=BOLD)
ORDER = list(range(1, 13)) + [14, 15, 16, 17, 13] + list(range(18, 139))
PAGE = {old: new for new, old in enumerate(ORDER, 1)}


def wrap(text, font, size, width):
    result = []
    line = ''
    for word in text.split():
        candidate = ' '.join(filter(None, [line, word]))
        if line and font.text_length(candidate, size) > width:
            result.append(line)
            line = word
        else:
            line = candidate
    if line:
        result.append(line)
    return result


class Page:
    def __init__(self, page, number, section, title):
        self.page = page
        self.y = 59
        self.links = []
        page.insert_font(fontname='TDRegular', fontfile=REGULAR)
        page.insert_font(fontname='TDBold', fontfile=BOLD)
        self.line('Transport Desk 0.5.5', 50, 766, 11)
        self.line(str(number), 549, 766, 11)
        page.draw_line((50, 750), (562, 750), color=LINE, width=0.8)
        self.paragraph(section, 14, bold=True, color=TEAL, gap=10)
        self.paragraph(title, 30, bold=True, gap=17)

    def line(self, text, x, y, size, bold=False, color=INK):
        self.page.insert_text((x, y), text, fontsize=size, fontname='TDBold' if bold else 'TDRegular', color=color)

    def paragraph(self, text, size=17, bold=False, color=INK, gap=11):
        for line in wrap(text, HEAVY if bold else FONT, size, 512):
            self.y += size * 1.25
            self.line(line, 50, self.y, size, bold, color)
        self.y += gap
        assert self.y < 744, (self.page.number, self.y, text)

    def steps(self, *steps):
        for i, step in enumerate(steps, 1):
            self.paragraph(f'{i}. {step}')

    def link(self, label, target, *, row=False):
        y = self.y + 18
        if not row:
            self.page.draw_rect((50, self.y, 562, y+7), color=None, fill=PALE)
        self.line(label, 57, y, 14, not row, TEAL)
        if row:
            self.line(str(PAGE[target]), 527, y, 14)
        bounds = fitz.Rect(50, self.y, 562, y+7)
        if isinstance(target, str):
            self.links.append({'kind': fitz.LINK_URI, 'from': bounds, 'uri': target})
        else:
            self.links.append({'kind': fitz.LINK_GOTO, 'from': bounds, 'page': PAGE[target]-1, 'to': fitz.Point(0, 0)})
        self.y = y + (6 if row else 12)

    def illustration(self, filename, caption, maxheight):
        img = fitz.Pixmap(str(ASSETS / filename))
        scale = min(512/img.width, maxheight/img.height)
        w, h = img.width*scale, img.height*scale
        self.page.insert_image((50, self.y, 50+w, self.y+h), stream=img.tobytes('jpeg', jpg_quality=88))
        self.page.draw_rect((50, self.y, 50+w, self.y+h), color=LINE, width=0.7)
        self.y += h + 3
        self.paragraph(caption, 13, color=TEAL, gap=7)


def contents(page):
    for label, rows in (
        ('Start here', [('Read this first',10),('Who does what',11),('Download the right components',12),('A map of the addresses',14)]),
        ('Install by platform and upgrade', [('Install the Mac apps',15),('Install the Windows apps',16),('Install on Ubuntu 24.04',17),('Upgrade an existing installation to 0.5.5',13),('First-run checklist',18),('Use the large-text controls',19)]),
        ('Scenario A · One Mac', [('A1 — Use a single Mac',20),('A2 — Start the simulator',21),('A3 — Configure and start TD Server',22),('A4 — Configure TD Client',23),('A5 — Open the app and check the addresses',24)]),
    ):
        page.paragraph(label, 16, bold=True, gap=2)
        for text, target in rows:
            page.link(text, target, row=True)
    page.link('Lab and real SAP deployment', 131)


def cover(page):
    emblem = ROOT.parent / 'outputs' / 'Transport-Desk-Approved-Logo.png'
    page.page.insert_image((50, page.y + 18, 370, page.y + 144), filename=str(emblem), keep_proportion=True)
    page.y += 166
    page.paragraph('Version 0.5.5 · Large-print edition', 24, bold=True, color=TEAL)
    page.paragraph('Revision 2 · December 9, 2026', 15)
    page.paragraph('Mac · Windows · Ubuntu · iPad browser access')
    page.link('Contents', 2)


def start(page):
    page.paragraph('This manual covers the installed Transport Desk 0.5.5 applications, configuration wizard, and transport operations.')
    page.paragraph('Install TD Server on a supported host on your corporate network. It reaches the SAP entry system and configured destinations through SAP RFC. The TD host needs network access to those SAP endpoints.')
    page.paragraph('SAP TMS and tp use the transport directory configured on the SAP side, commonly /usr/sap/trans on UNIX. Transport Desk components can run on separate hosts. The TD host needs neither a mount nor an operating-system account on the SAP transport directory.')
    page.paragraph('For a lab, run TD Simulator on the designated lab computer. It supplies a simulated SAP landscape and maintains its own lab files. For company SAP, use the endpoints and RFC account approved by SAP Basis.')
    page.link('Company SAP connection and prerequisites', 42)
    page.link('Lab and real SAP deployment', 131)


def upgrade(page):
    page.steps('Download the matching 0.5.5 installers. Record the TD Server HTTPS address, the Browser HTTPS address and the server public CA path.',
               'Wait for active imports to finish. Stop TD Client, then TD Server. Stop TD Simulator last if you are upgrading the lab simulator. Check each stopped confirmation before continuing.',
               'Back up the existing runtime folders and server data. Preserve the service identity, activation, TLS files and credential storage. Install the matching packages over the existing applications.',
               'For a lab, start the simulator. Start TD Server and wait for its HTTPS health check, then start TD Client and open Transport Desk.',
               'Check the 0.5.5 header, your existing activation, the saved setup, and an administrator sign-in. Verify startup checks in the company acceptance environment before resuming operations.')
    page.paragraph('Keep the existing data directories during the upgrade so the installation retains its license, users, and configuration.', 15, bold=True, color=TEAL)
    page.link('Verify startup before daily use', 71)


def server(page):
    page.steps('Open TD Server. For Scenario A, choose This computer only under Listening address. Check both HTTPS addresses and the server public CA certificate path.',
               'Click Confirm configuration. Read the result beside the button. Then start the background service and wait for the HTTPS health check to pass.')
    page.illustration('guide-server.png', '0.5.5 TD Server. The saved result appears inside Network configuration. This capture uses test ports.', 360)
    page.link('Continue to TD Client', 23)


def wizard(page):
    page.steps('Follow the seven named setup steps. A wide window has a step list and an active panel. At A++ in some windows, the active step uses the available width.',
               'Enter fields in the active panel. Read the result beside the button you used. Use Back and Next in the footer to change steps.',
               'Finish the seven steps and the startup checks before handing the app to requesters and approvers.')
    page.illustration('wizard-large-text.png', '0.5.5 wizard at A++. A fresh SAP connection begins with blank fields.', 275)
    page.link('Step 1 — Save and test', 43)
    page.link('Step 2 — Confirm clients and destination details', 45)


def company(page):
    page.steps('Ask SAP Basis for the entry SID, application-server host, system number, client, RFC account and any explicit TCP port.',
               'Place TD Server on an approved network host that can reach the SAP entry and destination endpoints. Install and test SNC requirements on the TD Server host if Basis mandates SNC.',
               'Save and test the connection, then discover the landscape. Basis validates the supported RFC interfaces, scoped permissions, queues and import behavior in the acceptance environment.')
    page.paragraph('Discovery reads SAP’s active TMS configuration through RFC. SAP performs its own transport-directory I/O. Ask Basis to check shared-directory access or transport-group settings inside SAP when an import fails at that layer.')
    page.link('SAP RFC technical account and authorization', 122)
    page.link('Lab and real SAP connection values', 133)
    page.link('SAP Help Portal · File structure for tp', 'https://help.sap.com/docs/ABAP_PLATFORM_NEW/4a368c163b08418890a406d413933ba7/3dad5c374ebc11d182bf0000e829fbfe.html')


def connection(page):
    page.steps('Enter the RFC values together. Expand SNC encryption settings when your deployment requires them.',
               'Choose Save. Read the confirmation in the form, then choose Test. Check that the tested SID and client match your entry system before you advance.')
    page.illustration('guide-rfc.png', '0.5.5 Step 1. Save, Test, and the connection result share one action area.', 365)
    page.link('Step 2 — Discover SAP landscape', 44)


def discovery(page):
    page.steps('Choose a Discovered route and confirm its source and destination client and endpoint details. Repeat for each discovered route.',
               'For the same-host lab, QAS uses 127.0.0.1, system 01, client 200, port 3301. PRD uses 127.0.0.1, system 02, client 300, port 3302.',
               'Choose Confirm discovered route clients. Read the result beneath that button, then choose Next.')
    page.illustration('guide-discovery.png', '0.5.5 Step 2. Confirmed route clients appear beside the confirmation action.', 300)
    page.link('Lab and real SAP route instructions', 134)


def operations(page):
    page.steps('Open Transport requests. Read landscape, request, and health information on the left. Use My transports and the request or action controls on the right.',
               'Use the panes in the same workspace to review data and act. Read the result beside the action or in its result area.',
               'Review Import history for actual return codes. Check worker health and scheduler status when investigating a pending request.')
    page.illustration('guide-operations.png', '0.5.5 transport operations. The data and action panes are on one screen.', 330)
    page.link('Lab and real SAP operations', 138)


def simulator(page):
    page.steps('Open TD Simulator and enter a lab-only RFC password of at least eight characters. Choose Start DEV, QAS and PRD, then verify that all three systems are running.',
               'Use that same lab password when connecting to the simulated SAP landscape in Transport Desk.',
               'To shut down, choose Stop landscape. Wait for Landscape stopped. If an error appears beside Stop landscape, read it before retrying.')
    page.illustration('guide-simulator.png', '0.5.5 TD Simulator after the stop action. The stopped status replaces the pending message.', 320)


def acceptance(page):
    page.steps('Verify 0.5.5 and make sure both services start, stop and restart from their controls.',
               'On a dedicated test installation, test administrator sign-in and recovery. Verify that activation and records survive.',
               'Commission the selected routes, prove the approval mailbox, and pass all setup checks.',
               'Test approval, denial, import results, and both report exports. Verify startup checks and persistence after restart.')
    page.paragraph('0.5.5 passed installed end-to-end lab checks on macOS Universal, Windows x64, Linux AMD64 and Linux ARM64. Qualify your SAP, company identity and mail environment before opening Transport Desk to users. Record the test requests, return codes and reviewers.')
    page.link('SAP RFC technical account and authorization', 122)


UPDATED = {
    1: ('Transport Desk', 'Installation and Operations Manual', cover),
    2: ('1 of 8', 'Contents', contents),
    10: ('Start here', 'Read this first', start),
    13: ('Install by platform and upgrade', 'Upgrade an existing installation to 0.5.5', upgrade),
    22: ('Scenario A · One Mac', 'A3 — Configure and start TD Server', server),
    40: ('Administrator · Seven-step setup', 'Use the configuration wizard', wizard),
    42: ('Administrator · Seven-step setup', 'Step 1 — Enter a company SAP destination', company),
    43: ('Administrator · Seven-step setup', 'Step 1 — Save and test', connection),
    45: ('Administrator · Seven-step setup', 'Step 2 — Confirm clients and destinations', discovery),
    72: ('Administrator · Commission and operate', 'Review transport operations', operations),
    80: ('Simulator · Practice before company SAP', 'Start and stop the landscape', simulator),
    121: ('Recovery and service care', 'Acceptance checklist for administrators', acceptance),
}

NEW_TITLES = {40:'Use the configuration wizard',45:'Step 2 — Confirm clients and destinations',72:'Review transport operations',80:'Start and stop the landscape'}


def update_retained_page(page, old):
    edits = []
    for r in page.search_for('0.5.4'):
        edits.append((r, '0.5.5'))
    if PAGE[old]!=old:
        # The printed page number is the only occurrence in the right footer.
        for r in page.search_for(str(old), clip=fitz.Rect(510,748,579,786)):
            edits.append((r, str(PAGE[old])))
    # Keep the named entries in the other contents pages aligned with the new headings.
    if old in range(3,10):
        names = [(40,'Use the two-panel wizard'),(45,'Step 2 — Confirm clients and destination details'),
                 (72,'Review the dashboard'), (80,'Start and check the landscape')]
        for target, previous in names:
            for r in page.search_for(previous):
                edits.append((r, NEW_TITLES[target]))
    if not edits:
        return
    for r, _ in edits:
        page.add_redact_annot(r, fill=(1,1,1), cross_out=False)
    page.apply_redactions(images=0, graphics=0, text=0)
    for r, replacement in edits:
        font_size = min(r.height * .73, 16)
        page.insert_text((r.x0, r.y1-r.height*.19), replacement, fontsize=font_size, color=INK)


def main(source, destination):
    original = fitz.open(source)
    assert original.page_count == len(ORDER)
    out = fitz.open()
    pending = []
    for old in ORDER:
        oldpage = original[old-1]
        if old in UPDATED:
            section, title, draw = UPDATED[old]
            drawing = Page(out.new_page(width=612, height=792), PAGE[old], section, title)
            draw(drawing)
            pending.append(drawing.links)
        else:
            out.insert_pdf(original, from_page=old-1, to_page=old-1, links=False)
            page = out[-1]
            update_retained_page(page, old)
            links = []
            for link in oldpage.get_links():
                link = {k:v for k,v in link.items() if k not in ('xref','id')}
                if link['kind']==fitz.LINK_GOTO:
                    link['page'] = PAGE[link['page']+1]-1
                links.append(link)
            pending.append(links)
    for page, links in zip(out,pending):
        for link in links:
            page.insert_link(link)
    toc = []
    for level, name, old in original.get_toc():
        if name == 'Plan an upgrade':
            continue
        toc.append([level, NEW_TITLES.get(old,name) if level==2 else name, PAGE[old]])
        if name == 'Install on Ubuntu 24.04':
            toc.append([2, 'Upgrade an existing installation to 0.5.5',PAGE[13]])
    out.set_toc(toc)
    out.set_metadata({'title':'Transport Desk 0.5.5 - Installation and Operations Manual','author':'Cuberoot Systems','subject':'Installation, upgrades, lab and company SAP operations'})
    out.subset_fonts()
    out.save(destination, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True)
    with fitz.open(destination) as revised:
        assert revised.page_count == 138
        assert not any('0.5.4' in p.get_text() for p in revised)
        assert 'Upgrade an existing' in revised[16].get_text().replace('\xa0',' ')
        assert '/usr/sap/trans' in revised[9].get_text()
        assert all(revised[PAGE[p]-1].get_images() for p in [22,40,43,45,72,80])
        assert sum(len(p.get_links()) for p in revised) >= 130
        for p in [1,2,17,22,40,42,43,45,72,80,121,122]:
            revised[p-1].get_pixmap(matrix=fitz.Matrix(1.0,1.0),alpha=False).save(str(ROOT / f'td-revised-guide-preview-{p}.png'))
        print(f'{revised.page_count} pages, {sum(len(p.get_links()) for p in revised)} links, 6 current screenshots, upgrade on page 17')


if __name__ == '__main__':
    main(*sys.argv[1:])

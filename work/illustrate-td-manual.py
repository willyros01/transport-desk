from pathlib import Path
import os
import re
import sys

import fitz


ROOT = Path(__file__).resolve().parent
CAPTURES = ROOT / 'td-guide-captures'
R3 = ROOT / 'td-guide-r3-captures'
INK = (.09, .16, .25)
TEAL = (.08, .36, .39)
PALE = (.92, .96, .97)
LINE = (.74, .82, .87)
REGULAR = '/System/Library/Fonts/Supplemental/Arial.ttf'
BOLD = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
FONT = fitz.Font(fontfile=REGULAR)
BOLD_FONT = fitz.Font(fontfile=BOLD)
LEFT, RIGHT, FOOT = 50, 562, 751

# Each procedure points to the exact application surface used on that page.
GROUPS = {
'client-control': ('14 15 16 18 20 23 24 25 27 28 29 30 31 116 132', 'TD Client. Confirm both HTTPS addresses and the public CA path. Once the client is running, choose Open Transport Desk.'),
'guide-server': ('17 19 22 26 71 114 115 118 119 120', 'TD Server. Use the network configuration and service controls. Check the result beside the action.'),
'guide-simulator': ('21 80 88 89 117', 'TD Simulator after shutdown. Landscape stopped replaces the progress message.'),
'simulator-running': ('79 81', 'TD Simulator with DEV, QAS and PRD running. Enter a count under Random transports, then choose Generate transports.'),
'owner-init': ('34', 'TD Owner before authority initialization. Enter and confirm the owner passphrase, then choose Initialize authority.'),
'owner-issue': ('35', 'TD Owner with an initialized authority. Enter the organization and validity, then choose Generate both keys.'),
'owner-keys': ('39', 'TD Owner key results. Copy the license and administrator setup key separately. Values are omitted from the illustration.'),
'activation': ('36', 'Activation. Paste the owner-issued license into the license field, then choose Activate License.'),
'administrator': ('37', 'First administrator. Use the matching administrator setup key and create a named sign-in.'),
'signin': ('32 33 38 91 92', 'Transport Desk sign-in. Use the named local account or the company sign-in option when your organization has enabled it.'),
'wizard-large-text': ('40', 'Configuration wizard at A++. The active task uses the available width. On wider layouts, the step list appears alongside it.'),
'guide-rfc': ('41 42 43 113 122 133', 'Step 1, Connect to SAP. Address and credentials are grouped above Save and Test. The result appears alongside the controls.'),
'discovery-inventory': ('44', 'Step 2 discovery result. Check the systems and listed routes before entering their destination details.'),
'guide-discovery': ('45', 'Step 2 confirmation. The result appears directly below Confirm discovered route clients.'),
'routes': ('46 47 134', 'Step 3, Routes and approval rules. Enable each approved route and confirm whether it requires approval before import.'),
'sso-local': ('48', 'Step 4, Company sign-in. Choose No company SSO for named local accounts.'),
'sso-entra': ('49', 'Step 4 with Microsoft Entra ID selected. Enter values issued by IT and register the redirect URI shown on the form.'),
'sso-oidc': ('50', 'Step 4 with an OpenID Connect provider selected. Enter the issuer and the approved application credentials.'),
'account-sso': ('51', 'Configure access with Company SSO selected. Enter the company sign-in user ID and choose Check company user ID.'),
'users-wizard': ('54', 'Step 5, Users and approvers. Use Create users and approvers to manage account and route permissions.'),
'account-local': ('52 83 135', 'Configure access for a local requester. Map the SAP user ID and grant permission on the relevant routes.'),
'account-email': ('53 97', 'Configure access with Email-only approver selected. The registered email identifies the approver.'),
'mail-wizard': ('55 64 136', 'Step 6, Email configuration and verification. Open the mailbox settings, send the setup test and check its result.'),
'mail-disabled': ('65', 'Email option Disabled. Choose the approved provider when a mailbox needs to be configured before verification.'),
'mail-gmail': ('56', 'Email setup with the Google Gmail or Workspace app-password option selected.'),
'mail-icloud': ('57', 'Email setup with Apple iCloud Mail selected. Advanced iCloud options provide an IMAP username override.'),
'mail-microsoft': ('58 59', 'Microsoft 365 company sign-in. Enter the mailbox and start the sign-in from Transport Desk.'),
'mail-custom': ('60', 'Custom SMTP and IMAP. SMTP sending appears first. Scroll down in the same form to reach IMAP receiving settings.'),
'mail-gateway': ('61', 'SMTP relay and inbound gateway. Configure the relay details and enter the token issued for the gateway.'),
'mail-graph': ('62', 'Microsoft Graph application configuration. Enter the mailbox and values supplied by Microsoft 365 administrators.'),
'mail-workspace': ('63', 'Google Workspace via Gmail API. Enter the approved mailbox and service-account credentials.'),
'mail-settings': ('66', 'Email settings. Update the sender display name and subject prefix, then save and review delivery.'),
'commission': ('67 68 130', 'Step 7 authorized transport test. Select the route and dedicated transport, check the authorization, then run the test.'),
'validation': ('69 121 129 137', 'Step 7 validation results. Resolve every item marked Needs attention before enabling operations.'),
'enable': ('70', 'Step 7 completion. Choose Complete setup and enable operations only after all checks pass.'),
'guide-operations': ('72 87 138', 'Transport operations. Landscape and import information are in the left pane. My transports and request actions are in the right pane.'),
'management': ('73 74 76', 'Transport management. Inspect the selected request, its SAP owner and release status before applying a route-specific action.'),
'queue-add': ('75', 'Transport management queue action. Select the destination route and the released transport before adding it to a target queue.'),
'override-approval': ('77', 'Override approval. Enter the request reference, approved override token and mandatory reason. The action is audited.'),
'import-history': ('78 90', 'Import history. Match the transport and target and review the recorded outcome and return code.'),
'organizer-login': ('82', 'Simulated SAP Transport Organizer. Sign in with the lab SAP identity. The organizer is for the isolated simulator.'),
'organizer-create': ('84', 'Simulated SAP Transport Organizer. Enter a description and change type, then choose Create request.'),
'organizer-release': ('93', 'Simulated SAP Transport Organizer. Release the tasks and request from the owned, modifiable transport card.'),
'approval-email': ('98 102', 'Transport Desk approval message captured from the lab mailbox test. Check the request details and reply from the registered approver mailbox.'),
'requester-pending': ('91', 'Requester view of a submitted transport. The status shows which approval the request is waiting for.'),
'requester-withdraw': ('95', 'Requester view. Open Withdraw request on an eligible request and enter the reason before confirming.'),
'requester-completed': ('96', 'Requester view of the same transport after processing. Compare the target and import return code with the original request.'),
'approver-review': ('99', 'Named approver in Transport Desk. My Approvals shows the routed request and its Approve and Deny actions.'),
'approver-deny': ('100', 'Named approver in Transport Desk. Enter the decision reason in the request card before choosing Deny.'),
'implementor-start': ('103', 'Implementor view. Start import appears on an approved request. A future schedule keeps the button disabled until the request is due.'),
'implementor-log': ('104', 'Implementor import evidence. Expand View detailed log and review the recorded target, return code and steps.'),
'move-request': ('94', 'Request a move. Choose the route and a released transport, then enter the reason and execution time.'),
'policy': ('101', 'Configure access. Use the Production approvals settings to require fresh MFA for production approvals.'),
'report-filters': ('106 107', 'Transport register filters. Apply the date, identity and status filters to find the relevant records.'),
'report-register': ('85 86 105 109 110', 'Transport register and audit reports. Review matching records, identities, decisions and outcome details.'),
'report-tools': ('108', 'Transport register export. Apply filters, then choose Download Excel or Download CSV.'),
'recovery': ('111 112', 'TD Server password recovery. With the worker stopped, enter the named user ID, administrator setup key and new password.'),
}
IMAGES = {int(page): (key, caption) for key, (pages, caption) in GROUPS.items() for page in pages.split()}
FIGURES_REPLACED = {22, 40, 43, 45, 72, 80}
EXTRA_STEPS = {
    20: ('Install Server, Client and Simulator on the Mac.', 'Start the Simulator, then the Server and Client.'),
    25: ('Choose the Mac for TD Server and Windows for TD Client.', 'Record both HTTPS addresses and copy the public CA to Windows.'),
    30: ('Start the Mac services.', 'Open the Mac Client’s Browser HTTPS address on the iPad.'),
    35: ('Open TD Owner on the issuer computer.', 'Enter the organization and validity. Choose Generate both keys.', 'Copy each key into its matching setup field.'),
    40: ('Open Installation setup.', 'Complete the named step in the active panel.', 'Read the result beside the action before choosing Next.'),
    41: ('Enter the lab values shown above into the corresponding fields.', 'Enter the lab-only password configured in TD Simulator.', 'Select Save, then Test.'),
    55: ('Choose Configure service mailbox.', 'Select your provider and complete the connection fields.', 'Send the setup test and check the result.'),
    79: ('Start the isolated lab.', 'Use DEV/100 as the first RFC destination.', 'Discover QAS/200 and PRD/300 in Step 2.'),
    84: ('Sign in to the lab organizer and open your request.', 'Release your tasks and the request.', 'Open Transport Desk and submit the released transport.'),
    99: ('For an in-app decision, sign in as the authorized approver.', 'In My Approvals, match the transport and target. Choose Approve and read the result.'),
    100: ('For an in-app denial, open the request under My Approvals.', 'Enter the mandatory decision reason, choose Deny and check the request status.'),
    103: ('For a manual import, sign in as an administrator authorized to implement the move.', 'When approvals are complete and the request is due, choose Start import on its request card.'),
    89: ('Find the lab directory for your platform.', 'Check permissions under the account running the simulator.'),
    108: ('Apply the desired report filters.', 'Choose Excel or CSV.', 'Check the adjacent download status and open the file.'),
    109: ('Find the transport and exact route.', 'Check the requester, approver and action notes.', 'Compare the import outcome with the SAP evidence.'),
    111: ('Stop TD Server.', 'Open Reset a local administrator password and fill the fields.', 'Restart the worker and test the new administrator sign-in.'),
}


def get_image(key):
    if key=='guide-discovery':
        return CAPTURES/'guide-discovery.png'
    for folder in (R3, CAPTURES):
        file = folder / (key + '.png')
        if file.exists():
            return file
    if os.environ.get('TD_LAYOUT_ONLY')=='1':
        return CAPTURES/'guide-rfc.png'
    raise FileNotFoundError(key)


def wrapped(text, font, size, width):
    lines, line = [], ''
    for word in text.split():
        test = (line+' '+word).strip()
        if line and font.text_length(test, size)>width:
            lines.append(line)
            line = word
        else:
            line = test
    if line:
        lines.append(line)
    return lines


def words(page):
    return [s for b in page.get_text('dict', flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)['blocks'] if 'lines' in b
            for line in b['lines'] for s in line['spans'] if s['text'].strip()]


def writer(page):
    page.insert_font(fontname='Manual', fontfile=REGULAR)
    page.insert_font(fontname='ManualBold', fontfile=BOLD)
    def put(x, y, value, size=12, bold=False, color=INK):
        page.insert_text((x,y), value, fontsize=size, fontname='ManualBold' if bold else 'Manual', color=color)
    return put


def notes_at(page, put, notes, top):
    cursor=top
    for i, step in enumerate(notes,1):
        for line in wrapped(f'{i}. {step}',FONT,13,RIGHT-LEFT):
            cursor+=16
            put(LEFT,cursor,line,13)
        cursor+=3
    return cursor+8


def illustrate(page, put, key, caption, top, cache, left=LEFT, right=RIGHT):
    file=get_image(key)
    if file not in cache:
        cache[file]=fitz.Pixmap(str(file))
    img=cache[file]
    a,b=img.width,img.height
    assert a>80 and b>25, (key,a,b)
    available=right-left
    lines=wrapped(caption,FONT,11,available)
    maximum = FOOT-top-24-13*len(lines)
    assert maximum>=99, (page.number+1,key,maximum)
    if a*maximum/b<338 and a>390:
        caption='Screen detail. '+caption
        lines=wrapped(caption,FONT,11,available)
        maximum=FOOT-top-24-13*len(lines)
        visible_height=min(b,int(maximum*a/min(430,available)))
        start_fraction={
            'account-email':.24,'account-sso':.30,'account-local':.05,'mail-custom':.06,
            'mail-gateway':.08,'report-register':.52,'validation':0,'commission':.48,
            'management':.16,'move-request':.10,'guide-operations':.04,'recovery':.04,
        }.get(key,.03)
        start=min(b-visible_height,int(b*start_fraction))
        chunk=fitz.IRect(0,start,a,start+visible_height)
        clipped=fitz.Pixmap(img.colorspace,chunk,img.alpha)
        clipped.copy(img,chunk)
        clipped.set_origin(0,0)
        img=clipped
        b=img.height
    data=img.tobytes('jpeg',jpg_quality=83)
    factor=min(available/a,maximum/b)
    width,height=a*factor,b*factor
    assert width>100 and height>15, (page.number+1,key,width,height)
    rect=fitz.Rect(left,top,left+width,top+height)
    page.insert_image(rect,stream=data)
    page.draw_rect(rect,color=LINE,width=.65)
    y=rect.y1+14
    for line in lines:
        put(left,y,line,11,color=TEAL)
        y+=13


def transformed(rect, clip, x, y, scale):
    original=fitz.Rect(rect)
    return fitz.Rect(x+(original.x0-clip.x0)*scale,y+(original.y0-clip.y0)*scale,
                     x+(original.x1-clip.x0)*scale,y+(original.y1-clip.y0)*scale)


def main(source, output):
    original=fitz.open(source)
    assert original.page_count==138
    titles={entry[2]:entry[1] for entry in original.get_toc()}
    out=fitz.open()
    post_links=[]
    cache={}
    for index, old in enumerate(original):
        number=index+1
        if number<=9:
            out.insert_pdf(original,from_page=index,to_page=index,links=False)
            post_links.append(old.get_links())
            continue
        page=out.new_page(width=612,height=792)
        put=writer(page)
        content=[s for s in words(old) if 22<s['bbox'][1]<738 and not (
            s['bbox'][1]>690 and ('Lab and real SAP instructions' in s['text'] or 'Return to the main manual section' in s['text']))]
        if number in FIGURES_REPLACED:
            images=old.get_image_info()
            assert images, number
            cut=images[0]['bbox'][1]-2
            content=[s for s in content if s['bbox'][3]<=cut+1]
        top=min(s['bbox'][1] for s in content)-3
        bottom=max(s['bbox'][3] for s in content)+3
        clip=fitz.Rect(36,top,576,bottom)
        mapped=IMAGES.get(number)
        add=EXTRA_STEPS.get(number,())
        old_links=old.get_links()
        below=[x for x in old_links if not fitz.Rect(x['from']).intersects(clip)]
        reserved = (210 if mapped else 0) + (22*len(add)+15 if add else 0) + 16*len(below)
        scale=min(.84,(FOOT-48-reserved)/clip.height,(RIGHT-LEFT)/clip.width)
        assert scale>.57,(number,scale)
        position=fitz.Rect(LEFT,43,LEFT+clip.width*scale,43+clip.height*scale)
        page.show_pdf_page(position,original,index,clip=clip)
        links=[]
        for x in old_links:
            r=fitz.Rect(x['from'])
            if r.intersects(clip):
                links.append({**x,'from':transformed(r & clip,clip,LEFT,43,scale)})
        y=position.y1+11
        for x in below:
            rect=fitz.Rect(x['from'])
            label=' '.join(old.get_textbox(rect).split()) or titles.get(x.get('page',-1)+1,'Related section')
            put(LEFT,y+10,label,11,color=TEAL)
            links.append({**x,'from':fitz.Rect(LEFT,y,RIGHT,y+13)})
            y+=16
        if add:
            alternatives={99:'Approve in Transport Desk',100:'Deny in Transport Desk',103:'Start the import manually'}
            if number in alternatives:
                put(LEFT,y+12,alternatives[number],13,bold=True,color=TEAL)
                y+=17
            y=notes_at(page,put,add,y)
        if number==77:
            illustrate(page,put,'override-settings','Set or replace the override token in Configure access.',y,cache,LEFT,300)
            illustrate(page,put,*mapped,y,cache,312,RIGHT)
        elif number==103:
            illustrate(page,put,'implementor-queue','Check the destination queue.',y,cache,LEFT,300)
            illustrate(page,put,*mapped,y,cache,312,RIGHT)
        elif mapped:
            illustrate(page,put,*mapped,y,cache)
        page.draw_line((LEFT,FOOT),(RIGHT,FOOT),color=LINE,width=.75)
        put(LEFT,769,'Transport Desk 0.5.5 · Revision 3',10)
        put(541,769,str(number),10)
        post_links.append(links)
    for page, links in zip(out,post_links):
        for link in links:
            page.insert_link({k:v for k,v in link.items() if k not in ('xref','id')})
    out.set_toc(original.get_toc())
    out.set_metadata({**original.metadata,'title':'Transport Desk 0.5.5 Installation and Operations Manual - Revision 3'})
    cover=out[0]
    r=cover.search_for('Revision 2')[0];cover.add_redact_annot(r,fill=(1,1,1),cross_out=False)
    subtitle=fitz.Rect(next(s['bbox'] for s in words(cover) if 'Version' in s['text'] and 'Large' in s['text']))
    cover.add_redact_annot(subtitle,fill=(1,1,1),cross_out=False)
    cover.apply_redactions(images=0,graphics=0)
    cover.insert_text((r.x0,r.y1-3.6),'Revision 3',fontsize=14,color=INK)
    cover.insert_text((subtitle.x0,subtitle.y1-5),'Version 0.5.5 · Illustrated edition',fontsize=22,color=TEAL)
    out.save(output,garbage=4,deflate=True,deflate_images=True,deflate_fonts=True)
    with fitz.open(output) as check:
        assert len(check)==138
        assert sum(len(p.get_links()) for p in check)==sum(len(p.get_links()) for p in original)
        assert all(check[p-1].get_image_info() for p in IMAGES),[p for p in IMAGES if not check[p-1].get_image_info()]
        assert not any('0.5.4' in page.get_text() for page in check)
        for p in (14,35,37,43,45,49,52,57,60,64,68,69,72,80,84,94,108,111,121):
            check[p-1].get_pixmap(alpha=False).save(str(ROOT/f'td-r3-preview-{p}.png'))
        print(f'{len(check)} pages. {len(IMAGES)} illustrated pages. {len(cache)} distinct screen captures.')


if __name__=='__main__':
    main(*sys.argv[1:])

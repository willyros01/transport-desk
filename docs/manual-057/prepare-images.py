"""Copy the screenshots the manual uses from the test runs into docs/manual-057/images.

The screenshots come from the real 0.5.7.3 app (td-native tests):
  td-native/test-results/early-look/  test-wizard-ipad, test-everyday-ipad, test-onboarding,
                                      test-desktop-ui, test-simulator-control
  td-native/test-results/             test-e2e-live.cjs with TD_GUIDE_CAPTURES=1 (guide-captures.cjs)
Empty background below the content is cropped, and images are scaled to at most 1400 px wide.
Run from the repository root:  python3 docs/manual-057/prepare-images.py
"""
import os, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
EARLY = os.path.join(ROOT, 'td-native', 'test-results', 'early-look')
GUIDE = os.path.join(ROOT, 'td-native', 'test-results')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'images')

# manual image name: (folder, test screenshot)
IMAGES = {
    'owner-init': (GUIDE, 'owner-init.png'), 'owner-issue': (GUIDE, 'owner-issue.png'), 'owner-keys': (GUIDE, 'owner-keys.png'),
    'server-window': (EARLY, 'w1-server.png'), 'client-window': (EARLY, 'w2-client.png'), 'server-recovery': (GUIDE, 'recovery.png'),
    'simulator-stopped': (EARLY, 'w3-simulator-stopped.png'), 'simulator-running': (EARLY, 'w3-simulator-running.png'),
    'simulator-not-responding': (EARLY, 'w3-simulator-not-responding.png'),
    'organizer-login': (GUIDE, 'organizer-login.png'), 'organizer-release': (GUIDE, 'organizer-release.png'),
    'first-start': (EARLY, '01-first-start.png'), 'sign-in': (EARLY, '02-sign-in.png'), 'sign-in-sso': (EARLY, 'onboarding-sign-in-sso.png'),
    'set-password': (EARLY, '10-set-password.png'),
    'connect': (EARLY, '03-connect.png'), 'connect-wrong-password': (EARLY, '13-connect-wrong-password.png'), 'routes': (EARLY, '04-routes.png'),
    'people-local': (EARLY, '05-people.png'), 'people-sso': (EARLY, 'onboarding-people-sso.png'), 'sso-entra': (GUIDE, 'sso-entra.png'),
    'sso-oidc': (GUIDE, 'sso-oidc.png'), 'people-switch': (EARLY, '11-people-switch.png'),
    'email-gmail': (EARLY, '14-email-gmail.png'), 'email-icloud': (GUIDE, 'mail-icloud.png'), 'email-outlook': (GUIDE, 'mail-outlook.png'),
    'email-microsoft': (EARLY, '15-email-microsoft.png'), 'email-server': (EARLY, '06-email-server.png'),
    'finish-authorize': (EARLY, '07-finish-authorize.png'), 'finish-ready': (EARLY, '08-finish-ready.png'),
    'finish-failed': (EARLY, '16-finish-failed-check.png'), 'confirm-change': (EARLY, '12-confirm-change.png'),
    'admin-transports': (EARLY, '09-menu-transports.png'), 'password-eye': (EARLY, 'everyday-00-password-eye.png'),
    'requester-ask': (EARLY, 'everyday-01-requester-ask.png'), 'requester-status': (EARLY, 'everyday-07-requester-status.png'),
    'change-password': (EARLY, 'everyday-09-change-password-phone.png'), 'approval-email': (EARLY, 'everyday-02-approval-email-phone.png'),
    'my-approvals': (EARLY, 'everyday-04-approver-phone.png'), 'mover': (EARLY, 'everyday-05-mover.png'),
    'mover-imported': (EARLY, 'everyday-06-mover-imported.png'), 'reports': (EARLY, 'everyday-08-reports.png'),
    'setup-more': (GUIDE, 'more-settings.png'),
    'landscape-queues': (GUIDE, 'm-landscape-queues.png'), 'processed': (GUIDE, 'm-processed.png'),
    'schedule': (GUIDE, 'm-schedule.png'), 'emergency': (GUIDE, 'm-emergency.png'),
}

def crop_bottom(im):
    """Remove rows at the bottom that are the plain page background, keeping a small margin."""
    rgb = im.convert('RGB'); w, h = rgb.size; px = rgb.load()
    bg = px[w // 2, h - 1]
    def plain(y):
        for x in range(0, w, 4):
            if sum(abs(a - b) for a, b in zip(px[x, y], bg)) > 12: return False
        return True
    y = h - 1
    while y > 0 and plain(y): y -= 1
    return rgb.crop((0, 0, w, min(h, y + 1 + max(12, w // 60))))

os.makedirs(OUT, exist_ok=True)
for name, (folder, file) in IMAGES.items():
    source = os.path.join(folder, file)
    if not os.path.exists(source): sys.exit('Missing screenshot ' + source + ': run the test that makes it first.')
    im = crop_bottom(Image.open(source))
    if im.width > 1400: im = im.resize((1400, round(im.height * 1400 / im.width)), Image.LANCZOS)
    im.save(os.path.join(OUT, name + '.png'), optimize=True)
    print(name, im.size)

"""Render the existing double-click installer with hashes of the CI-built packages."""
import hashlib, pathlib, subprocess, sys
from pathlib import Path
root=Path(__file__).resolve().parent.parent
stage=root/'release-stage'
version=sys.argv[1]
arch=sys.argv[2]
assert arch in ('amd64','arm64')
shown=version.replace('+','.')
src=root/'scripts/linux-install'
text=(src/'install-transport-desk.sh').read_text().replace('@VERSION@',shown).replace('@PACKAGE_VERSION@',version).replace('@ARCH@',arch)
for role in ('server','client','simulator','owner'):
    files=list((stage/role).glob('*.deb'))
    assert len(files)==1, role
    file=files[0]
    for field,expected in [('Package','td-'+role),('Version',version),('Architecture',arch)]:
        assert subprocess.check_output(['dpkg-deb','-f',str(file),field],text=True).strip()==expected
    with file.open('rb') as inp: digest=hashlib.file_digest(inp,'sha256').hexdigest()
    text=text.replace('@HASH_'+role.upper()+'@',digest)
assert '@HASH_' not in text and '@ARCH@' not in text
out=stage/'installer';out.mkdir(exist_ok=True)
(out/'install-transport-desk.sh').write_text(text)
(out/'install-transport-desk.sh').chmod(0o755)
(out/'Install-Transport-Desk.desktop').write_text((src/'Install-Transport-Desk.desktop').read_text().replace('@VERSION@',shown))

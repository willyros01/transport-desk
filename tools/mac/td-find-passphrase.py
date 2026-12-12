#!/usr/bin/env python3
"""Transport Desk: find your forgotten OWNER passphrase from your own guesses.

Runs only on your Mac, reads only ~/.transportdesk-owner/owner-private.pem, sends nothing
anywhere and changes nothing. You type the passphrases you think it might be (one per line);
it tries each one plus common slips: capital letters, a missing, doubled or swapped letter,
a space before/after, and common endings like ! 1 123 . ?

Use:   python3 td-find-passphrase.py
"""
import base64, getpass, hashlib, os, sys, itertools

# ---- tiny AES-256 decryption (standard library has none) ----
S = [0]*256
def _init():
    p = q = 1
    while True:
        p = p ^ ((p << 1) & 0xFF) ^ (0x1B if p & 0x80 else 0)
        q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xFF
        if q & 0x80: q ^= 0x09
        x = q ^ (((q << 1) | (q >> 7)) & 0xFF) ^ (((q << 2) | (q >> 6)) & 0xFF) ^ (((q << 3) | (q >> 5)) & 0xFF) ^ (((q << 4) | (q >> 4)) & 0xFF)
        S[p] = x ^ 0x63
        if p == 1: break
    S[0] = 0x63
_init()
SI = [0]*256
for i, v in enumerate(S): SI[v] = i
def xt(a): return ((a << 1) ^ 0x1B) & 0xFF if a & 0x80 else a << 1
def mul(a, b):
    r = 0
    while b:
        if b & 1: r ^= a
        a = xt(a); b >>= 1
    return r
M9 = [mul(i, 9) for i in range(256)]; M11 = [mul(i, 11) for i in range(256)]
M13 = [mul(i, 13) for i in range(256)]; M14 = [mul(i, 14) for i in range(256)]
def expand(key):
    w = [list(key[i:i+4]) for i in range(0, 32, 4)]
    rc = 1
    for i in range(8, 60):
        t = list(w[i-1])
        if i % 8 == 0:
            t = [S[b] for b in t[1:] + t[:1]]; t[0] ^= rc; rc = xt(rc)
        elif i % 8 == 4:
            t = [S[b] for b in t]
        w.append([w[i-8][j] ^ t[j] for j in range(4)])
    return [sum(w[r*4:r*4+4], []) for r in range(15)]
def dec_block(rk, b):
    s = [b[i] ^ rk[14][i] for i in range(16)]
    for r in range(13, -1, -1):
        s = [s[((i//4 - i % 4) % 4)*4 + i % 4] for i in range(16)]  # inverse shift rows
        s = [SI[x] for x in s]
        s = [s[i] ^ rk[r][i] for i in range(16)]
        if r:
            n = []
            for c in range(4):
                a = s[c*4:c*4+4]
                n += [M14[a[0]]^M11[a[1]]^M13[a[2]]^M9[a[3]], M9[a[0]]^M14[a[1]]^M11[a[2]]^M13[a[3]],
                      M13[a[0]]^M9[a[1]]^M14[a[2]]^M11[a[3]], M11[a[0]]^M13[a[1]]^M9[a[2]]^M14[a[3]]]
            s = n
    return bytes(s)

# ---- read the encrypted key (PKCS#8, PBES2 / PBKDF2 / AES-256-CBC) ----
def der(b, i=0):
    tag = b[i]; l = b[i+1]; i += 2
    if l & 0x80:
        n = l & 0x7F; l = int.from_bytes(b[i:i+n], 'big'); i += n
    return tag, b[i:i+l], i + l
def seq(b):
    out, i = [], 0
    while i < len(b):
        t, v, i = der(b, i); out.append((t, v))
    return out
PRF = {bytes.fromhex('2a864886f70d0209'): 'sha256', bytes.fromhex('2a864886f70d0207'): 'sha1',
       bytes.fromhex('2a864886f70d020a'): 'sha384', bytes.fromhex('2a864886f70d020b'): 'sha512'}
def load(path):
    text = open(path).read()
    if 'ENCRYPTED PRIVATE KEY' not in text: sys.exit('This key file is not passphrase-protected in the expected way.')
    body = ''.join(l for l in text.splitlines() if l and not l.startswith('-----'))
    d = base64.b64decode(body)
    top = seq(der(d)[1]); alg = seq(top[0][1]); data = top[1][1]
    params = seq(alg[1][1]); kdf = seq(params[0][1]); kp = seq(kdf[1][1])
    salt = kp[0][1]; it = int.from_bytes(kp[1][1], 'big'); prf = 'sha1'
    for t, v in kp[2:]:
        if t == 0x30: prf = PRF.get(seq(v)[0][1], 'sha1')
    enc = seq(params[1][1]); iv = enc[1][1]
    if enc[0][1] != bytes.fromhex('6086480165030401' + '2a'):
        sys.exit('Unexpected cipher in the key file.')
    return salt, it, prf, iv, data
def works(pw, salt, it, prf, iv, data):
    key = hashlib.pbkdf2_hmac(prf, pw.encode('utf-8'), salt, it, 32)
    rk = expand(key)
    first = bytes(a ^ b for a, b in zip(dec_block(rk, data[:16]), iv))
    if first[0] != 0x30: return False                      # quick reject
    prev, out = iv, b''
    for k in range(0, len(data), 16):
        blk = data[k:k+16]; out += bytes(a ^ b for a, b in zip(dec_block(rk, blk), prev)); prev = blk
    pad = out[-1]
    return 1 <= pad <= 16 and out.endswith(bytes([pad])*pad) and out[0] == 0x30

# ---- variations of each guess ----
ENDINGS = ['', '!', '1', '!!', '123', '.', '?', '1!', '!1', '12', '2026', '2025', '#', '@', '$']
def variants(g):
    base = {g, g.strip()}
    out = set()
    for b in base:
        cases = {b, b.lower(), b.upper(), b[:1].upper() + b[1:], b[:1].lower() + b[1:], b.swapcase(), b.title()}
        for c in cases:
            for e in ENDINGS:
                out.update({c + e, ' ' + c + e, c + e + ' '})
        for c in cases:
            for i in range(len(c)):
                out.add(c[:i] + c[i+1:])                       # one letter missing
                out.add(c[:i] + c[i] + c[i:])                  # one letter doubled
                out.add(c[:i] + c[i].swapcase() + c[i+1:])     # one letter in the other case
                if i + 1 < len(c): out.add(c[:i] + c[i+1] + c[i] + c[i+2:])  # two letters swapped
    return [v for v in out if len(v) >= 16] or list(out)

def main():
    path = os.path.expanduser('~/.transportdesk-owner/owner-private.pem')
    if not os.path.exists(path): sys.exit('No owner key found at ' + path)
    salt, it, prf, iv, data = load(path)
    print('Type the passphrases you think it could be, one per line.')
    print('Your typing is hidden. Press Return on an empty line to start.')
    guesses = []
    while True:
        g = getpass.getpass('Guess %d: ' % (len(guesses) + 1))
        if not g: break
        guesses.append(g)
    if not guesses: sys.exit('No guesses typed. Nothing was tried.')
    tried = 0
    for g in guesses:
        for v in variants(g):
            tried += 1
            if tried % 500 == 0: print('  tried %d ...' % tried, flush=True)
            if works(v, salt, it, prf, iv, data):
                print('\nFOUND IT. Your owner passphrase is shown between the arrows:')
                print('  -->%s<--' % v)
                print('Save it in your password manager now. Do not paste it into any chat.')
                return
    print('\nNot found after %d tries. Run it again with more guesses (other words, years, endings).' % tried)

if __name__ == '__main__':
    main()

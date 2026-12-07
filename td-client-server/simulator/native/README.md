# Direct RFC peer — engineering checkpoint
This loopback-only server implements NI length framing, Unicode negotiation, gateway conversation negotiation, classic RFC password logon, dynamically generated system identity, RFCPING, RFC_GET_FUNCTION_INTERFACE and STFC_CONNECTION. No SAP gateway service, proprietary ABAP function, or HTTP endpoint is involved. Uses saprfclib's MPL-2.0 codec and RFC record helpers, pinned to the reviewed upstream commit 7a958c2d7c873e79adc5e3a923b28fd5e2364163. No SAP SDK is included.
 
1. Install Python 3.12 or later.
2. Create a virtual environment: python -m venv .venv
3. Install the dependency using the virtual environment's pip: pip install -r requirements.txt
4. Run python test_peer.py using the same environment. It tests three independent listening systems, valid and invalid logons, identity, ping, metadata lookup, and dynamic echo over TCP.
5. For manual lab testing set TD_LAB_RFC_USER and TD_LAB_RFC_PASSWORD to lab-only credentials, then run python peer.py --sid DEV --sysnr 00 --client 100 --port 3300. QAS and PRD can use 3301 and 3302 and their own credentials. Do not expose these listeners beyond loopback. Classic password scrambling is not encryption. SNC is unsupported.
 
NOT RELEASE READY: standard TMS/CTS functions, their full metadata, persistent transports, and genuine JCo compatibility remain unimplemented or unverified. Do not direct an operational TD server at this peer. Unknown functions reject instead of returning fabricated success. The commissioning gate must stay closed. No production credentials should ever be used.

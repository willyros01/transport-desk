import pexpect,os,tempfile,pathlib,subprocess,json,urllib.request,ssl,time
base=pathlib.Path('td-simple').resolve()
with tempfile.TemporaryDirectory() as home:
 env=dict(os.environ,HOME=home)
 children=[]
 def launch(part):
  p=pexpect.spawn('bash',[str(base/('TD-'+part)/('Start-'+part+'.txt'))],env=env,encoding='utf-8',timeout=60);children.append(p);return p
 try:
  sim=launch('Simulator')
  for _ in range(5):sim.expect_exact('[Enter to confirm, Q to cancel]');sim.sendline('')
  sim.expect_exact('Set lab-only RFC password:');sim.sendline('LabPassword-test-1234');sim.expect_exact('RFC lab listening')
  server=launch('Server')
  for _ in range(6):server.expect(r'\]: ');server.sendline('')
  server.expect_exact('TD server 0.4.2 listening at')
  client=launch('Client')
  for _ in range(6):client.expect(r'\]: ');client.sendline('')
  client.expect('TD client 0.4.2')
  cfg=json.loads((pathlib.Path(home)/'.transportdesk-client/runtime.json').read_text())
  ctx=ssl.create_default_context(cafile=cfg['caCert'])
  data=json.loads(urllib.request.urlopen(cfg['publicOrigin']+'/api/health',context=ctx).read())
  print('PASS actual simulator + server + client, all default confirmations; client HTTPS health:',data)
 finally:
  for p in reversed(children):
   if p.isalive():p.sendcontrol('c');time.sleep(.4);p.close(force=True)

import subprocess,time,pathlib,json,http.server,socketserver,threading,hashlib
base=pathlib.Path('/home/delorenj/code/33GOD/holocene/.worktrees/holoc-110-microphone-readiness');out=base/'evidence/holoc-110/stale-page-final';adb=['adb','-s','emulator-5554'];sim=[str(base/'apps/auto/tools/sim_drive.sh')];pkg='io.automaticai.holocene.qa110';r=[]
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  b=(out/'fixture.html').read_bytes();self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b)
 def log_message(self,*a):pass
server=socketserver.TCPServer(('127.0.0.1',5190),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
def run(label,args,delay=0):
 p=subprocess.run(args,cwd=base,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=40);o=p.stdout
 if label.endswith('audio'):o=''.join(x for x in o.splitlines(True) if pkg in x and ('rec start' in x or 'rec stop' in x or 'rec update' in x))
 if label.endswith('permission'):o=''.join(x for x in o.splitlines(True) if 'RECORD_AUDIO' in x or 'installerPackageName=' in x)
 if label.endswith('logs'):o=''.join(x for x in o.splitlines(True) if x.strip() and x.strip()[0].isdigit() and float(x.split()[0])>=r[0]['epoch'])
 r.append(dict(label=label,epoch=time.time(),argv=args,code=p.returncode,output=o));(out/'commands.json').write_text(json.dumps(r,indent=2)+'\n');print(label,p.returncode,o[-250:],flush=True)
 if p.returncode:raise RuntimeError(label)
 time.sleep(delay)
def snap(label):
 for n,c in [('ui',['exec-out','uiautomator','dump','/dev/tty']),('permission',['shell','dumpsys','package',pkg]),('audio',['shell','dumpsys','audio']),('logs',['logcat','-d','-v','epoch','-s','HoloceneSpeech','HoloceneWheel','HoloceneProbe','HoloceneKeys'])]:run(label+'-'+n,adb+c)
try:
 run('start',adb+['shell','getprop','ro.build.fingerprint']);run('install',adb+['install','-r','-i','com.android.vending',str(base/'apps/auto/app/build/outputs/apk/debug/app-debug.apk')]);run('installed-hash',adb+['shell','sha256sum $(pm path --user 10 '+pkg+' | cut -d: -f2)']);run('hostmic-off',adb+['emu','avd','hostmicoff']);run('force-stop',adb+['shell','am','force-stop','--user','10',pkg]);run('revoke',adb+['shell','pm','revoke','--user','10',pkg,'android.permission.RECORD_AUDIO']);run('reverse',adb+['reverse','tcp:5190','tcp:5190']);run('park',sim+['park']);run('launch',adb+['shell','am','start','--user','10','-n',pkg+'/sh.delo.holocene.auto.MainActivity','--es','sh.delo.holocene.extra.PAD_URL','http://localhost:5190/'],10);run('confirm-offer',sim+['key','playpause'],3);snap('dialog');run('grant-down',sim+['key','down']);run('grant-confirm',sim+['key','center'],8);snap('grant');run('drive',sim+['drive'],4);run('record',sim+['key','playpause'],12);snap('record');run('cancel',sim+['key','86'],5);snap('cancel');run('park-end',sim+['park']);
finally:server.shutdown()

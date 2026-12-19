import subprocess,sys,time,os
from pathlib import Path
src=Path('src').resolve()
guard="""import sys,os;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from episode_guard import guard;guard(os.getppid(),Path.cwd(),float(sys.argv[2]),float(sys.argv[3]))"""
js="""const {spawn}=require('node:child_process');
const child=spawn('/usr/bin/python3',['-c',...process.argv.slice(1)],{stdio:['pipe','ignore','inherit']});
child.stdin.write('.');
if(process.env.MODE==='stuck'){process.on('SIGTERM',()=>{});while(true){}}
setInterval(()=>child.stdin.write('.'),50);
if(process.env.MODE==='clean') setTimeout(()=>process.exit(0),1000);
"""
for mode in ('clean','deadline','stuck'):
 p=subprocess.run(['node','-e',js,guard,src,'0.5','2'],env={**os.environ,'MODE':mode},timeout=12,capture_output=True,text=True)
 print(mode,p.returncode,p.stderr,flush=True)
 assert p.returncode=={'clean':0,'deadline':-15,'stuck':-9}[mode]

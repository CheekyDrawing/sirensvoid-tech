import os
if os.environ.get("SV_RESTORE_ARCHIVED_RUNTIME") != "1":
 raise RuntimeError("ARCHIVED_RUNTIME_DISABLED: configure and review the historical backup script before running")
"""Bounded, verified metadata snapshots. Never deletes or modifies original data."""
import pathlib,os,fcntl,gzip,hashlib,json,time,sqlite3,tempfile
mount=pathlib.Path('/mnt/feeder-storagebox')
root=mount/'server-backups/catalogue-integrity-v1'
health=pathlib.Path('/var/www/sirensvoid/web/storage/sirens-vault/health/archive-protection.json')
os.umask(0o077)
def report(value):
 value['checkedAt']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
 tmp=health.with_suffix('.json.tmp');tmp.write_text(json.dumps(value,indent=2));tmp.chmod(0o644);tmp.replace(health)
try:
 with open('/var/lib/sirensvoid-recovery/metadata-snapshot.lock','a') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  if not os.path.ismount(mount):raise RuntimeError('BACKUP_MOUNT_UNAVAILABLE: refusing to write backups onto root disk')
  root.mkdir(parents=True,exist_ok=True);root.chmod(0o700)
  used=sum(p.stat().st_size for p in root.rglob('*') if p.is_file())
  free=os.statvfs(root).f_bavail*os.statvfs(root).f_frsize
  if used>64*1024**3 or free<20*1024**3:raise RuntimeError('BACKUP_CAPACITY_GUARD: retained snapshots require review; originals untouched')
  stamp=time.strftime('%Y%m%dT%H%M%SZ',time.gmtime());dest=root/stamp;dest.mkdir()
  sources={
   'vault-index.json':'/var/www/sirensvoid/web/storage/sirens-vault/index.json',
   'creator-content.json':'/var/www/sirensvoid/web/data/sv_creator_content.json',
   'creator-deleted.json':'/var/www/sirensvoid/web/data/sv_creator_content_deleted.json',
   'catalogue-metrics.json':'/var/www/sirensvoid/web/storage/sirens-vault/health/catalogue-metrics.json',
  }
  manifest=[]
  def preserve(name,source):
   output=dest/(name+'.gz');digest=hashlib.sha256();count=0
   with open(source,'rb') as inp,gzip.open(output,'wb',compresslevel=1) as out:
    before=os.fstat(inp.fileno())
    while chunk:=inp.read(1024*1024):digest.update(chunk);out.write(chunk);count+=len(chunk)
    after=os.fstat(inp.fileno())
   if before.st_size!=count or (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns):raise RuntimeError('SOURCE_CHANGED_IN_PLACE:'+name)
   verified=hashlib.sha256()
   with gzip.open(output,'rb') as check:
    while chunk:=check.read(1024*1024):verified.update(chunk)
   if digest.digest()!=verified.digest():raise RuntimeError('BACKUP_CHECKSUM_MISMATCH:'+name)
   manifest.append({'name':name,'source':str(source),'bytes':count,'sha256':digest.hexdigest(),'compressedBytes':output.stat().st_size})
  for name,source in sources.items():
   if name=='creator-deleted.json' and not pathlib.Path(source).exists():continue
   preserve(name,source)
  sqliteSource='/var/www/sirensvoid/web/storage/sirens-vault/search/vault-search.sqlite'
  scratch=pathlib.Path(tempfile.mkdtemp(prefix='metadata-snapshot-',dir='/var/lib/sirensvoid-recovery'))
  snapshot=scratch/'search-consistent.sqlite'
  if os.statvfs(scratch).f_bavail*os.statvfs(scratch).f_frsize < 1024**3:raise RuntimeError('ROOT_RESERVE_LOW')
  src=sqlite3.connect('file:'+sqliteSource+'?mode=ro',uri=True);target=sqlite3.connect(snapshot)
  try:
   src.backup(target,pages=128,sleep=.05)
   if target.execute('pragma quick_check').fetchone()[0]!='ok':raise RuntimeError('SQLITE_BACKUP_INVALID')
   target.execute('pragma wal_checkpoint(TRUNCATE)')
   target.execute('pragma journal_mode=DELETE')
  finally:
   target.close();src.close()
  preserve('vault-search.sqlite',snapshot)
  # Only the redundant uncompressed file created in this run is removed.
  assert snapshot.parent==scratch and scratch.parent==pathlib.Path('/var/lib/sirensvoid-recovery') and scratch.name.startswith('metadata-snapshot-')
  snapshot.unlink()
  scratch.rmdir()
  (dest/'manifest.json').write_text(json.dumps({'version':1,'complete':True,'files':manifest},indent=2))
  report({'ok':True,'snapshot':str(dest),'files':len(manifest),'originalsModified':False,'retention':'No automatic pruning; 64 GiB capacity guard','scope':'Vault indexes and comic metadata; not a complete PostgreSQL or media backup'})
  print(json.dumps({'ok':True,'snapshot':str(dest),'files':len(manifest)}))
except Exception as error:
 report({'ok':False,'error':str(error),'originalsModified':False});raise

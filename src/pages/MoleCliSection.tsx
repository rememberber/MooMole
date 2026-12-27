import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert, Download, ExternalLink, RefreshCw, TerminalSquare } from 'lucide-react'
import { errorText, moleCliLatest, moleCliLocal, openLink, type CliInstallation, type CliManageRequest, type LatestCli, type LocalCli } from '../api'
import { useI18n } from '../i18n'
import { useTask } from '../task'
import { Console, Modal } from '../ui'

const GUIDE = 'https://github.com/tw93/Mole#quick-start'
const RELEASES = 'https://github.com/tw93/Mole/releases'
let recent: { value: LatestCli; at: number } | null = null
let latestFlight: Promise<LatestCli> | null = null
let localFlight: Promise<LocalCli> | null = null
function getLocal() {
  if (!localFlight) localFlight = moleCliLocal().finally(() => { localFlight = null })
  return localFlight
}
function getLatest() {
  if (!latestFlight) latestFlight = moleCliLatest().then(value => {
    recent = { value, at: Date.now() }
    return value
  }).finally(() => { latestFlight = null })
  return latestFlight
}
function compare(a?: string | null, b?: string | null): number | null {
  if (!a || !b || !/^\d+\.\d+\.\d+$/.test(a) || !/^\d+\.\d+\.\d+$/.test(b)) return null
  const av=a.split('.').map(Number), bv=b.split('.').map(Number)
  for (let i=0;i<3;i++) if (av[i]!==bv[i]) return av[i] > bv[i] ? 1 : -1
  return 0
}

export function MoleCliSection({ bundledVersion, disabled }: { bundledVersion: string | null; disabled: boolean }) {
  const { t } = useI18n()
  const { state, start } = useTask()
  const [local, setLocal] = useState<LocalCli | null>(null)
  const [latest, setLatest] = useState<LatestCli | null>(recent?.value ?? null)
  const [detecting,setDetecting] = useState(true)
  const [checking,setChecking] = useState(false)
  const [localError,setLocalError] = useState<string|null>(null)
  const [checkError,setCheckError] = useState<string|null>(null)
  const [linkError,setLinkError] = useState<string|null>(null)
  const [request,setRequest] = useState<CliManageRequest|null>(null)
  const alive=useRef(false)
  const mine=state.owner==='settings'&&state.task?.kind==='moleCliManage'
  const lastCompleted=useRef<number|null>(null)
  const busy=disabled||state.running||detecting||checking
  const refreshLocal=useCallback(async ()=>{
    setDetecting(true);setLocalError(null)
    try { const value=await getLocal();if(alive.current)setLocal(value) }
    catch(e){if(alive.current)setLocalError(errorText(e))}
    finally{if(alive.current)setDetecting(false)}
  },[])
  const refreshLatest=useCallback(async ()=>{
    setChecking(true);setCheckError(null)
    try{const value=await getLatest();if(alive.current)setLatest(value)}
    catch(e){if(alive.current)setCheckError(errorText(e))}
    finally{if(alive.current)setChecking(false)}
  },[])
  useEffect(()=>{
    alive.current=true
    void refreshLocal()
    if(!recent || Date.now()-recent.at>5*60_000 || recent.value.releaseError || recent.value.brewError)void refreshLatest()
    return()=>{alive.current=false}
  },[refreshLocal,refreshLatest])
  useEffect(()=>{
    if(mine&&!state.running&&state.id!==lastCompleted.current){lastCompleted.current=state.id;void refreshLocal()}
  },[mine,state.running,state.id,refreshLocal])
  const link=async(url:string)=>{
    setLinkError(null)
    try{await openLink(url)}catch(e){setLinkError(errorText(e))}
  }
  const target=(item:CliInstallation)=>item.manager==='homebrew'?latest?.brewVersion:latest?.version
  const canManage=(r:CliManageRequest)=>{
    if(busy||localError||!local)return false
    if(r.action==='install')return !local.installations.length&&local.brewPath===r.path&&!!latest?.brewVersion
    const item=local.installations.find(x=>x.path===r.path&&x.version===r.version&&x.manager===r.manager)
    return !!item?.canUpdate&&compare(item.version,target(item))===-1
  }
  return <section className="setting-section" aria-labelledby="cli-heading">
    <h2 id="cli-heading">{t('cli.title')}</h2>
    <div className="setting-group cli-card">
      <div className="setting-row cli-versions-head">
        <div><strong>{t('cli.latest')}</strong><div className="sub">{latest?.version??t('cli.notChecked')}</div></div>
        <button data-testid="cli-check" disabled={detecting||checking||state.running} onClick={()=>{void refreshLocal();void refreshLatest()}}><RefreshCw size={14} className={checking||detecting?'spin':''}/>{checking?t('cli.checking'):t('cli.check')}</button>
      </div>
      <div className="setting-row"><span>{t('cli.brewLatest')}</span><span className="settings-value">{latest?.brewVersion??'—'}</span></div>
      <div className="setting-row setting-row-description"><div><strong>{t('cli.bundled')}</strong><p>{t('cli.bundledNote')}</p>{compare(bundledVersion,latest?.version)===-1&&<p>{t('cli.bundledOutdated')}</p>}</div><span className="muted settings-value">{bundledVersion??'—'}</span></div>
      <div className="cli-local">
        <strong>{t('cli.local')}</strong>
        {detecting&&!local?<p role="status" className="muted">{t('cli.detecting')}</p>:null}
        {local&&!local.installations.length?<><p>{t('cli.notInstalled')}</p><p className="muted">{t(local.brewPath?'cli.installHint':'cli.noBrew')}</p>
          {local.brewPath&&<button data-testid="cli-install" className="primary" disabled={busy||!!localError||!latest?.brewVersion} onClick={()=>setRequest({action:'install',manager:'homebrew',path:local.brewPath!,version:null})}><Download size={14}/>{t('cli.install')}</button>}</>:null}
        {local?.installations.map(item=>{
          const relation=compare(item.version,target(item))
          const actionable=item.canUpdate&&(item.manager==='homebrew'||item.manager==='script')&&relation===-1
          return <div className="cli-installation" key={item.path}>
            <div className="cli-installation-info"><strong>{item.version??'—'} · {t(item.manager==='homebrew'?'cli.homebrew':item.manager==='script'?'cli.script':'cli.unknown')}</strong><code>{item.path}</code>
              {!item.canUpdate?<p>{t('cli.unverified')}</p>:relation===0?<p>{t('cli.current')}</p>:relation===1?<p>{t('cli.newer')}</p>:relation===null?<p>{t('cli.waitVersion')}</p>:<p>{t('cli.target',{v:target(item)??'—'})}</p>}
            </div>
            {actionable&&<button data-testid="cli-update" className="primary" disabled={busy||!!localError} onClick={()=>{if(item.manager!=='unknown')setRequest({action:'update',manager:item.manager,path:item.path,version:item.version})}}><RefreshCw size={14}/>{t('cli.update')}</button>}
          </div>
        })}
      </div>
      {(localError||checkError||latest?.releaseError||latest?.brewError||linkError)&&<div className="update-feedback update-warning" role="alert"><CircleAlert size={16}/><div>
        {localError&&<div>{t('cli.localError')}: {localError}</div>}
        {checkError&&<div>{t('cli.remoteError')}: {checkError} {latest&&t('cli.stale')}</div>}
        {latest?.releaseError&&<div>{t('cli.remoteError')}: {latest.releaseError}</div>}
        {latest?.brewError&&<div>{t('cli.brewError')}: {latest.brewError}</div>}
        {linkError&&<div>{linkError}</div>}
      </div></div>}
      <div className="cli-links">
        <button className="ghost" onClick={()=>void link(latest?.releaseUrl??RELEASES)}><ExternalLink size={14}/>{t('cli.release')}</button>
        <button className="ghost" onClick={()=>void link(GUIDE)}><ExternalLink size={14}/>{t('cli.manual')}</button>
      </div>
      {mine&&<div className="cli-terminal">
        <p className="setting-note"><TerminalSquare size={14}/> {t(state.running?'cli.active':'cli.result')}</p>
        <Console owner="settings"/>
      </div>}
    </div>
    {request&&<Modal title={t(request.action==='install'?'cli.confirmInstall':'cli.confirmUpdate')} confirm={t(request.action==='install'?'cli.install':'cli.update')} confirmDisabled={!canManage(request)}
      onCancel={()=>setRequest(null)} onConfirm={()=>{if(!canManage(request))return;const confirmed=request;setRequest(null);void start('settings',{kind:'moleCliManage',request:confirmed})}}>
      <p>{t('cli.confirmBody')}</p>
      <p>{t('cli.command')}</p>
      <code className="cli-command">{request.manager==='homebrew'? `brew ${request.action==='install'?'install':'upgrade'} homebrew/core/mole` : 'mole update'}</code>
      <p className="cli-path">{request.path}</p>
    </Modal>}
  </section>
}

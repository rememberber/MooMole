// Browser contract tests of the built React UI. All Tauri commands/events are in-memory fixtures.
// Never open an installed application, scan the disk, invoke the native CLI, or use real user data.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { extname, resolve, join } from 'node:path'
import { chromium } from 'playwright'

const dist = resolve(import.meta.dirname, '../dist')
const pages = ['clean', 'uninstall', 'optimize', 'analyze', 'status', 'history', 'settings']
const labels = {
  'zh-CN': ['清理', '卸载应用', '优化', '空间分析', '系统状态', '历史记录', '设置'],
  en: ['Clean', 'Uninstall', 'Optimize', 'Disk Usage', 'Status', 'History', 'Settings'],
  ja: ['クリーンアップ', 'アンインストール', '最適化', 'ディスク使用量', 'システム状態', '履歴', '設定'],
}
const version = JSON.parse(await readFile(join(import.meta.dirname, '../package.json'), 'utf8')).version
let browser, server, origin
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }

before(async () => {
  await readFile(join(dist, 'index.html'))
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path))
    try {
      if (!file.startsWith(dist + '/')) throw new Error('outside built frontend')
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
      res.end(await readFile(file))
    } catch {
      if (!res.headersSent) res.writeHead(404)
      res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ headless: true })
})
after(async () => {
  await browser?.close()
  if (server?.listening) await new Promise(resolveClose => server.close(resolveClose))
})

const fixture = {
  directory: null,
  engine: { version: '1.78.0', revision: 'fixture', path: '/fixture/mole' },
  cliLocal: {installations:[],brewPath:"/opt/homebrew/bin/brew"},
  cliLatest: {version:"1.78.0",releaseUrl:"https://github.com/tw93/Mole/releases/tag/V1.78.0",brewVersion:"1.78.0",releaseError:null,brewError:null},
  apps: [
    { name: 'Same Editor', bundle_id: 'test.editor.first', uninstall_name: 'Same Editor', source: 'Manual', path: '/Applications/Same Editor.app', size: '3.1 GB' },
    { name: 'Same Editor', bundle_id: 'test.editor.second', uninstall_name: 'Same Editor', source: 'Manual', path: '/Users/fixture/Applications/Same Editor.app', size: '2.2 GB' },
    { name: 'Developer Demo', bundle_id: 'test.developer', uninstall_name: 'Developer Demo', source: 'Homebrew', path: '/Applications/Developer Demo.app', size: '1.2 GB' },
    { name: 'Store Demo', bundle_id: 'test.store', uninstall_name: 'Store Demo', source: 'App Store', path: '/Applications/Store Demo.app', size: '--' },
  ],
  status: {
    hardware: { model: 'Fixture Mac', cpu_model: 'Fixture CPU', os_version: 'macOS Fixture' }, uptime: '2h', health_score: 72, health_score_msg: 'Fixture memory pressure',
    cpu: { usage: 14.7, core_count: 10, load1: 1.8 }, gpu: [{ name: 'Fixture GPU', usage: 22 }],
    memory: { used: 24500000000, total: 32000000000, used_percent: 76.6, pressure: 'warn', swap_used: 3100000000 },
    disks: [
      { mount: '/', device: '/dev/disk1', used: 238000000000, total: 256000000000, used_percent: 93, external: false, fstype: 'apfs' },
      { mount: '/Volumes/Fixture External', device: '/dev/disk2', used: 345000000000, total: 1000000000000, used_percent: 34.5, external: true, fstype: 'apfs', purgeable: 2000000000 },
    ],
    network: [{ name: 'en1', rx_rate_mbs: 5.6, tx_rate_mbs: .8, ip: '192.0.2.10' }],
    proxy: { enabled: true, type: 'HTTP', host: '127.0.0.1:9999' }, batteries: [],
    thermal: { cpu_temp: 48, gpu_temp: 50, system_power: 17 }, trash_size: 2100000000,
    top_processes: [{ name: 'Fixture Process', pid: 123, cpu: 20.1, memory: 5.3, memory_bytes: 450000000 }],
    collected_at: new Date().toISOString(),
  },
  history: {
    sessions: [
      { run_id: 'fixture-clean', command: 'clean', started_at: new Date(Date.now()-600000).toISOString(), ended_at: new Date(Date.now()-540000).toISOString(), items: 10, size: '1.2 GB', operation_count: 10, failed_tasks: 1, actions: { removed: 9, failed: 1 } },
      { run_id: 'fixture-uninstall', command: 'uninstall', started_at: new Date(Date.now()-300000).toISOString(), ended_at: new Date(Date.now()-240000).toISOString(), items: 2, size: '100 MB', operation_count: 2, failed_tasks: 0, actions: { trashed: 2 } },
    ],
    deletions: [{ timestamp: new Date(Date.now()-300000).toISOString(), path: '/fixture/old-demo.app', mode: 'trash', status: 'trashed', size_kb: 100000, command: 'uninstall' }],
  },
  update: { version: '99.0.0', notes: 'Synthetic release notes: verified test package', releaseUrl: 'https://example.invalid/fixture', autoInstall: true, asset: { fileName: 'fixture.dmg', size: 10000000, sha512: 'f'.repeat(128) } },
}

async function open(t, { lang='zh-CN', dark=false, width=860, height=560, holds=[], defaultUpdatePreferences=false }={}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', locale: lang, reducedMotion: 'reduce' })
  const errors = [], external = []
  await context.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue()
    external.push(route.request().url())
    return route.abort()
  })
  await context.addInitScript(({ lang, fixture, holds, version, defaultUpdatePreferences }) => {
    let seq=0, activeId=null, preparingId=null
    const callbacks=new Map(), events=new Map(), calls=[], waiting=new Map(), fail=new Map(), suspended=new Set(holds), unknown=[]
    const data=structuredClone(fixture)
    const action=(cmd,args)=>cmd==='query' ? 'query:'+args.query.kind : cmd
    const analyze=(path)=>{
      if (data.analysis && data.analysis.path === path) return structuredClone(data.analysis)
      if (path==='/Fixture') return { path, overview:false, scan_status:'complete', total_size:3000000000, entries:[{ name:'Projects',path:'/Fixture/Projects',is_dir:true,size:2500000000,scan_status:'complete'},{ name:'Demo.file',path:'/Fixture/Demo.file',is_dir:false,size:500000000,scan_status:'complete' }] }
      if (path==='/Fixture/Projects') return { path, overview:false, scan_status:'partial', total_size:2500000000, entries:[{ name:'Synthetic Cache',path:'/Fixture/Projects/Cache',is_dir:true,size:2500000000,scan_status:'partial' }] }
      return { path:path||'/', overview:!path, scan_status:'complete', total_size:10000000000, entries:[{ name:'Applications',path:'/Applications',is_dir:true,size:7000000000,scan_status:'complete'},{ name:'Fixture',path:'/Fixture',is_dir:true,size:3000000000,scan_status:'complete' }] }
    }
    window.fixture={
      calls, unknown,
      emit(event,payload) {
        for(const [id,x] of events) if(x.event===event) callbacks.get(x.handler)?.({event,id,payload})
      },
      result(id,code=0) {
        if (id===activeId) activeId=null
        this.emit('term-exit',{id,code})
      },
      set(key,value) { data[key]=value },
      hold(key) { suspended.add(key) },
      nextError(key,text) { fail.set(key,text) },
      release(key, error) {
        suspended.delete(key)
        for (const p of waiting.get(key)||[]) error ? p.reject(Error(error)) : p.resolve()
        waiting.delete(key)
      },
    }
    window.__TAURI_INTERNALS__={
      transformCallback(fn) { const id=++seq; callbacks.set(id,fn); return id },
      unregisterCallback(id) { callbacks.delete(id) },
      invoke: async (cmd,args={})=>{
        calls.push({cmd,args})
        if(cmd==='plugin:event|listen'){ const id=++seq;events.set(id,args);return id }
        if(cmd==='plugin:event|unlisten'){events.delete(args.eventId);return null}
        const key=action(cmd,args)
        if(cmd==='term_start') preparingId=args.id
        try {
          if(suspended.has(key)) await new Promise((resolve,reject)=>{
            const list=waiting.get(key)||[];list.push({resolve,reject});waiting.set(key,list)
          })
          if(fail.has(key)){const message=fail.get(key);fail.delete(key);throw Error(message)}
        } finally { if(cmd==='term_start') preparingId=null }
        switch(cmd) {
          case 'plugin:app|version': return version
          case 'mole_cli_local': return structuredClone(data.cliLocal)
          case 'mole_cli_latest': return structuredClone(data.cliLatest)
          case 'engine_info': return structuredClone(data.engine)
          case 'query':
            switch(args.query.kind){
              case 'apps': return structuredClone(data.apps)
              case 'analyze': return analyze(args.query.path)
              case 'status': return structuredClone(data.status)
              case 'history': return structuredClone(data.history)
              default: throw Error('unexpected query')
            }
          case 'app_icon':
            if(args.path==='/Applications/Developer Demo.app' && args.bundleId==='test.developer') return Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQXcAAAAASUVORK5CYII='),c=>c.charCodeAt(0))
            return null // absent/stale fixture icon safely falls back
          case 'choose_directory': return data.directory
          case 'cancel_scan':
            window.fixture.release('query:analyze','Fixture scan cancelled')
            return null
          case 'term_start':
            if(activeId!=null) throw Error('Existing fixture task')
            if(!Number.isSafeInteger(args.id))throw Error('Missing session id')
            activeId=args.id
            return activeId
          case 'term_stop':
            if(args.id===preparingId){window.fixture.release('term_start','Fixture startup cancelled');return null}
            if(args.id!==activeId) throw Error('Stale fixture session')
            return null
          case 'term_input': case 'term_resize':
            if(args.id!==activeId) throw Error('Stale fixture session')
            return null
          case 'operation_busy': case 'term_busy': return activeId!==null || preparingId!==null
          case 'update_check': return structuredClone(data.update)
          case 'update_download': return '/fixture/verified.dmg'
          case 'update_install': return null
          case 'update_ready': case 'update_maintenance': case 'update_recovery_notice': case 'reveal': case 'open_trash': case 'open_link': return null
          default: unknown.push(cmd);throw Error('Unexpected fixture command '+cmd)
        }
      },
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(_event,id){events.delete(id)}}
    localStorage.setItem('lang',lang)
    if (!defaultUpdatePreferences) {
      localStorage.setItem('update.autoCheck','false')
      localStorage.setItem('update.autoDownload','true')
    }
  }, {lang, fixture, holds, version, defaultUpdatePreferences})
  const page=await context.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror',err=>errors.push(err.message))
  await page.goto(origin)
  await page.locator('.nav-item').first().waitFor()
  t.after(async()=>{
    const unknown=await page.evaluate(()=>window.fixture.unknown).catch(()=>[])
    await context.close()
    assert.deepEqual(errors,[],'No unhandled page errors')
    assert.deepEqual(unknown,[],'All invoked native commands must be explicitly mocked')
    assert.deepEqual(external,[],'Fixture must not contact external services')
  })
  return page
}

const nav=async(page,name)=>{
  await page.locator('.nav-item').nth(pages.indexOf(name)).click()
  await page.locator('.page').waitFor()
}
const count=(page,cmd,kind)=>page.evaluate(({cmd,kind})=>window.fixture.calls.filter(c=>c.cmd===cmd&&(!kind||c.args.query?.kind===kind)).length,{cmd,kind})
const waitCount=(page,cmd,n,kind)=>page.waitForFunction(({cmd,n,kind})=>window.fixture.calls.filter(c=>c.cmd===cmd&&(!kind||c.args.query?.kind===kind)).length>=n,{cmd,n,kind},{timeout:5000})
const last=(page,cmd)=>page.evaluate(cmd=>window.fixture.calls.filter(c=>c.cmd===cmd).at(-1)?.args,cmd)
const invokeFixture=(page,method,...args)=>page.evaluate(({method,args})=>window.fixture[method](...args),{method,args})
const modal=page=>page.getByRole('dialog')
const safeFocus=async(page)=>{
  await modal(page).waitFor()
  assert.match(await page.evaluate(()=>document.activeElement?.textContent??''),/取消|Cancel|キャンセル/i,'Cancel must receive initial focus')
}
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const textVisible=async(page,text)=>page.getByText(text,{exact:false}).first().waitFor({timeout:5000})
const noTask=async(page)=>assert.equal(await count(page,'term_start'),0)

test('seven-page navigation fits compact and normal windows in light/dark zh/en/ja',async t=>{
  const matrix = Object.keys(labels).flatMap(lang=>[false,true].flatMap(dark=>[[lang,dark,860,560],[lang,dark,1040,700]]))
  for (const [lang,dark,width,height] of matrix) {
    await t.test(lang+' '+(dark?'dark':'light')+' '+width, async st=>{
      const page=await open(st,{lang,dark,width,height})
      for(const [index,name] of pages.entries()){
        await nav(page,name)
        const selected=page.locator('.nav-item').nth(index)
        assert.equal(await selected.getAttribute('aria-current'),'page')
        assert.match(await selected.innerText(),new RegExp(labels[lang][index],'i'))
        const geometry=await page.locator('.toolbar').evaluate(el=>({
          width:el.clientWidth,scroll:el.scrollWidth,right:el.getBoundingClientRect().right,
          actionsRight:el.querySelector('.toolbar-actions')?.getBoundingClientRect().right??0,viewport:innerWidth,
        }))
        assert.ok(geometry.right<=geometry.viewport+2,name+' page must fit: '+JSON.stringify(geometry))
        assert.ok(geometry.actionsRight<=geometry.viewport+2,name+' toolbar must fit: '+JSON.stringify(geometry))
        const screenshotDir=process.env.MOOMOLE_UI_SCREENSHOTS_DIR
        if(screenshotDir && ((lang==='zh-CN' && !dark && width===1040) || (lang==='ja' && dark && width===860))) {
          await page.waitForTimeout(150) // let synthetic asynchronous cards and fonts settle
          await page.screenshot({path:join(screenshotDir,lang+'-'+name+'.png'),animations:'disabled'})
        }
      }
      await noTask(page)
    })
  }
})

test('maintenance opens native dry-run by default, preserves session ID and confirms real execution',async t=>{
  const page=await open(t)
  const preview=page.getByTestId('maintenance-preview')
  assert.equal(await page.getByRole('button',{name:/开始清理/}).count(),0,'Real cleaning must not be offered before a successful preview')
  await preview.click()
  await waitCount(page,'term_start',1)
  const first=await last(page,'term_start')
  assert.deepEqual(first.task,{kind:'clean',dryRun:true})
  assert.ok(Number.isSafeInteger(first.id))
  await invokeFixture(page,'emit','term-data',{id:first.id,data:'Fixture preview\r\n'})
  await invokeFixture(page,'emit','term-exit',{id:first.id+999,code:0})
  await page.waitForTimeout(100)
  // A stale completion must not enable starting a second operation.
  assert.equal(await count(page,'term_start'),1)
  const stop=page.getByRole('button',{name:/停止/}).first()
  assert.equal(await stop.isEnabled(),true)
  await invokeFixture(page,'result',first.id,0)
  // The exact real-run label is an existing localized entry.
  const run=page.getByTestId('maintenance-run')
  await run.click()
  await safeFocus(page)
  await page.keyboard.press('Shift+Tab')
  assert.ok(await modal(page).evaluate(el=>el.contains(document.activeElement)),'Modal traps keyboard focus')
  await page.keyboard.press('Escape')
  assert.equal(await count(page,'term_start'),1)
  await run.click()
  await safeFocus(page)
  await modal(page).getByRole('checkbox').check()
  await modal(page).getByRole('button',{name:/开始清理/}).click()
  await waitCount(page,'term_start',2)
  const second=await last(page,'term_start')
  assert.deepEqual(second.task,{kind:'clean',dryRun:false})
  assert.notEqual(second.id,first.id)
  await invokeFixture(page,'result',second.id,0)
})

test('analyze retains path after navigation and cancellable scan does not replace old data',async t=>{
  const page=await open(t)
  await nav(page,'analyze')
  await textVisible(page,'Fixture')
  await page.getByText('Fixture',{exact:true}).first().click()
  await page.getByTestId('analyze-path').waitFor()
  await page.waitForFunction(()=>document.querySelector('[data-testid="analyze-path"]')?.textContent?.includes('/Fixture'))
  await textVisible(page,'Projects')
  await nav(page,'clean')
  await nav(page,'analyze')
  assert.match(await page.getByTestId('analyze-path').innerText(),/Fixture/)
  await invokeFixture(page,'hold','query:analyze')
  await page.getByText('Projects',{exact:true}).first().click()
  await page.getByTestId('analyze-cancel').click()
  await page.waitForFunction(()=>window.fixture.calls.some(c=>c.cmd==='cancel_scan'))
  await textVisible(page,'Projects')
  assert.match(await page.getByTestId('analyze-path').innerText(),/Fixture/)
})

test('status serializes slow polling, reports updates and displays external disk',async t=>{
  const page=await open(t,{holds:['query:status']})
  await nav(page,'status')
  await waitCount(page,'query',1,'status')
  await page.waitForTimeout(5600) // longer than the 5s polling cadence
  assert.equal(await count(page,'query','status'),1,'slow status query must not overlap')
  await invokeFixture(page,'release','query:status')
  await page.getByTestId('status-updated').waitFor()
  await textVisible(page,'/Volumes/Fixture External')
  assert.ok(await page.getByTestId('status-disk').count()>=2)
  await page.getByTestId('status-pause').click()
  const atPause=await count(page,'query','status')
  await page.waitForTimeout(5600)
  assert.equal(await count(page,'query','status'),atPause,'paused polling must not invoke native queries')
  await invokeFixture(page,'nextError','query:status','Fixture telemetry temporarily unavailable')
  await page.getByTestId('status-pause').click()
  await textVisible(page,'Fixture telemetry temporarily unavailable')
  await textVisible(page,'/Volumes/Fixture External')
})

test('history renders local results, supports command filter and exposes real deletion record',async t=>{
  const page=await open(t)
  await nav(page,'history')
  await page.getByTestId('history-command-filter').waitFor()
  await page.getByTestId('history-command-filter').selectOption('uninstall')
  await page.getByTestId('history-detail').first().click()
  await page.getByTestId('history-deletions-tab').click()
  await textVisible(page,'/fixture/old-demo.app')
  await noTask(page)
})

test('uninstall selection remains explicit, rejects ambiguous names and clears hidden choices',async t=>{
  const page=await open(t)
  await nav(page,'uninstall')
  await textVisible(page,'Developer Demo')
  const appRow=page.locator('tbody tr').filter({has:page.getByRole('checkbox',{name:'Developer Demo — /Applications/Developer Demo.app'})})
  const icon=appRow.locator('.maintenance-app-icon img')
  await icon.waitFor()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.maintenance-app-icon img')).some(x=>x.complete&&x.naturalWidth===1))
  assert.ok(await count(page,'app_icon')>0)
  assert.equal(await page.locator('tbody tr').filter({has:page.getByRole('checkbox',{name:'Same Editor — /Applications/Same Editor.app'})}).locator('.maintenance-app-icon img').count(),0,'Missing native icon retains generic fallback')
  await page.getByRole('checkbox',{name:'Developer Demo — /Applications/Developer Demo.app'}).check()
  const search=page.locator('input[type="search"], .search input').first()
  await search.fill('no such app fixture')
  const selection=page.getByTestId('uninstall-selection')
  assert.match(await selection.innerText(),/隐藏/,'Hidden selection needs an explicit visible warning')
  assert.ok(await page.getByTestId('uninstall-preview').isDisabled(),'Hidden selection cannot be executed without resolving filters')
  await page.getByTestId('uninstall-clear').click()
  await search.fill('')
  await page.getByRole('checkbox',{name:'Same Editor — /Applications/Same Editor.app'}).check()
  const preview=page.getByTestId('uninstall-preview')
  assert.ok(await preview.isDisabled(),'Duplicate matching names must not launch selected direct uninstall')
  await noTask(page)
  assert.ok(await page.getByTestId('uninstall-interactive').isEnabled(),'Mole native confirmation fallback remains available')
})

test('fresh profiles automatically check and silently download but preserve explicit opt-outs after restart',async t=>{
  const page=await open(t,{defaultUpdatePreferences:true})
  await nav(page,'settings')
  const autoCheck=page.getByRole('switch',{name:/自动检查更新/})
  const autoDownload=page.getByRole('switch',{name:/静默下载更新/})
  assert.equal(await autoCheck.isChecked(),true)
  assert.equal(await autoDownload.isChecked(),true)
  assert.equal(await autoDownload.isEnabled(),true)
  await waitCount(page,'update_check',1)
  await waitCount(page,'update_download',1)
  await page.getByRole('button',{name:/重启并更新/}).first().waitFor()
  assert.equal(await count(page,'update_install'),0,'Silent download never installs automatically')
  await autoDownload.uncheck()
  await page.reload()
  await nav(page,'settings')
  assert.equal(await autoCheck.isChecked(),true,'Saved checking choice is preserved')
  assert.equal(await autoDownload.isChecked(),false,'Saved download opt-out is preserved')
  await waitCount(page,'update_check',1)
  await textVisible(page,'99.0.0')
  assert.equal(await count(page,'update_download'),0,'No silent transfer after explicit download opt-out')
  await autoCheck.uncheck()
  await page.reload()
  await nav(page,'settings')
  assert.equal(await autoCheck.isChecked(),false,'Saved check opt-out is preserved')
  assert.equal(await autoDownload.isChecked(),false)
  assert.equal(await autoDownload.isEnabled(),false)
  // Wait beyond the normal automatic-check startup delay in a fully mocked browser.
  await page.waitForTimeout(3800)
  assert.equal(await count(page,'update_check'),0)
  assert.equal(await count(page,'update_download'),0)
  assert.equal(await count(page,'update_install'),0)
})

test('update flow shows failure, retry, release notes, progress and explicit safe restart confirmation',async t=>{
  const page=await open(t)
  await nav(page,'settings')
  const autoDownload=page.getByRole('switch',{name:/静默下载更新/})
  assert.equal(await autoDownload.isEnabled(),false,'Auto-download cannot be enabled when auto-check is off')
  assert.equal(await autoDownload.isChecked(),false)
  await invokeFixture(page,'nextError','update_check','Fixture update offline')
  await button(page,'检查更新').click()
  await textVisible(page,'Fixture update offline')
  const retry=page.getByRole('button',{name:/重试检查|检查更新/}).first()
  await retry.click()
  await textVisible(page,'99.0.0')
  await textVisible(page,'Synthetic release notes: verified test package')
  await textVisible(page,'上次成功检查')
  await invokeFixture(page,'nextError','update_download','Fixture download interrupted')
  await page.getByRole('button',{name:/^下载/}).first().click()
  await textVisible(page,'Fixture download interrupted')
  await invokeFixture(page,'hold','update_download')
  await page.getByRole('button',{name:/重试下载/}).first().click()
  await waitCount(page,'update_download',2)
  await invokeFixture(page,'emit','update-progress',[3000000,10000000])
  const progress=page.locator('progress')
  await progress.waitFor()
  await page.waitForFunction(()=>Number(document.querySelector('progress')?.value)===3000000)
  assert.equal(Number(await progress.getAttribute('value')),3000000)
  await invokeFixture(page,'release','update_download')
  const install=page.getByRole('button',{name:/重启并更新/}).first()
  await install.waitFor()
  await invokeFixture(page,'nextError','update_check','Fixture check temporarily unavailable')
  await button(page,'检查更新').click()
  await textVisible(page,'Fixture check temporarily unavailable')
  await install.click()
  await safeFocus(page)
  await page.keyboard.press('Escape')
  assert.equal(await count(page,'update_install'),0,'Escape must never restart')
  await install.click()
  await safeFocus(page)
  await modal(page).getByRole('button',{name:/重启并更新/}).click()
  await waitCount(page,'update_install',1)
})

test('terminal stop requires explicit confirmation before force and ignores stale exit event',async t=>{
  const page=await open(t)
  await nav(page,'optimize')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page,'term_start',1)
  const task=await last(page,'term_start')
  assert.deepEqual(task.task,{kind:'optimize',dryRun:true})
  const stop=page.getByRole('button',{name:/停止/}).first()
  await stop.click()
  await waitCount(page,'term_stop',1)
  assert.deepEqual(await last(page,'term_stop'),{id:task.id,force:false})
  await invokeFixture(page,'emit','term-exit',{id:task.id+100,code:0})
  await page.waitForTimeout(100)
  const force=page.getByRole('button',{name:/强制停止|强制终止/}).first()
  await force.click()
  await safeFocus(page)
  assert.equal(await count(page,'term_stop'),1,'opening force dialog must not force stop')
  await page.keyboard.press('Escape')
  assert.equal(await count(page,'term_stop'),1)
  await force.click()
  await safeFocus(page)
  await modal(page).getByRole('button',{name:/强制停止|强制终止/}).click()
  await waitCount(page,'term_stop',2)
  assert.deepEqual(await last(page,'term_stop'),{id:task.id,force:true})
  await invokeFixture(page,'result',task.id,130)
})

test('uninstall direct preview binds exact identity and a changed inventory cannot retain selection',async t=>{
  const page=await open(t)
  await nav(page,'uninstall')
  const check=page.getByRole('checkbox',{name:'Developer Demo — /Applications/Developer Demo.app'})
  await check.check()
  assert.equal(await page.getByTestId('uninstall-run').count(),0)
  await page.getByTestId('uninstall-preview').click()
  await waitCount(page,'term_start',1)
  const preview=await last(page,'term_start')
  const selected={name:'Developer Demo',path:'/Applications/Developer Demo.app',bundleId:'test.developer',uninstallName:'Developer Demo'}
  assert.deepEqual(preview.task,{kind:'uninstall',dryRun:true,apps:[selected]})
  await invokeFixture(page,'result',preview.id,0)
  await page.getByTestId('uninstall-run').click()
  await safeFocus(page)
  assert.match(await modal(page).innerText(),/\/Applications\/Developer Demo\.app/)
  assert.match(await modal(page).innerText(),/test\.developer/)
  await page.keyboard.press('Escape')
  assert.equal(await count(page,'term_start'),1)
  // Simulate replacing the application at its same path with a new identity.
  const changed=fixture.apps.map(a=>a.bundle_id==='test.developer'?{...a,bundle_id:'test.replaced'}:a)
  await invokeFixture(page,'set','apps',changed)
  await page.getByRole('button',{name:/关闭输出/}).click()
  await waitCount(page,'query',2,'apps')
  await check.waitFor()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('input[type="checkbox"]')).every(x=>!x.checked))
  assert.ok(await page.getByTestId('uninstall-preview').isDisabled())
  assert.equal(await count(page,'term_start'),1)
})

test('whitelist management invokes only the native Mole wrapper and never modifies files directly',async t=>{
  const page=await open(t)
  await page.getByTestId('maintenance-whitelist').click()
  await waitCount(page,'term_start',1)
  const {id,task}=await last(page,'term_start')
  assert.deepEqual(task,{kind:'whitelist',target:'clean'})
  await invokeFixture(page,'result',id,0)
  assert.equal(await page.getByTestId('maintenance-run').count(),0,'Managing a whitelist is not a successful dry-run')
})

test('failed or cancelled preview cannot grant real execution; blocked exit remains actionable',async t=>{
  const page=await open(t)
  await invokeFixture(page,'nextError','term_start','Fixture native start failed')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page,'term_start',1)
  await textVisible(page,'Fixture native start failed')
  assert.equal(await page.getByTestId('maintenance-run').count(),0)
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page,'term_start',2)
  const session=await last(page,'term_start')
  await invokeFixture(page,'emit','operation-exit-blocked',null)
  await page.locator('.shell-notice').waitFor()
  await page.getByRole('button',{name:/停止/}).first().click()
  await waitCount(page,'term_stop',1)
  await invokeFixture(page,'result',session.id,0) // even a zero exit after stopping is a cancelled preview
  await page.waitForTimeout(100)
  assert.equal(await page.getByTestId('maintenance-run').count(),0)
})

test('xterm code loads only on first task, and stop safely cancels native preparation',async t=>{
  const page=await open(t,{holds:['term_start']})
  const xtermLoaded=page=>page.evaluate(()=>performance.getEntriesByType('resource').some(r=>/\/assets\/xterm-[^/]+\.js$/.test(new URL(r.name).pathname)))
  assert.equal(await xtermLoaded(page),false,'xterm must not be eagerly fetched at launch')
  for(const name of ['analyze','status','history','settings']) await nav(page,name)
  await page.waitForTimeout(100)
  assert.equal(await xtermLoaded(page),false,'Read-only navigation must not fetch xterm')
  await nav(page,'clean')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page,'term_start',1)
  const {id}=await last(page,'term_start')
  assert.equal(await xtermLoaded(page),true,'First terminal operation loads the lazy xterm code')
  await page.getByRole('button',{name:/停止/}).first().click()
  await waitCount(page,'term_stop',1)
  assert.deepEqual(await last(page,'term_stop'),{id,force:false})
  await page.getByRole('button',{name:/关闭输出/}).waitFor()
  assert.equal(await page.getByTestId('maintenance-run').count(),0,'Cancelled native preparation never grants actual cleaning')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page,'term_start',2)
  await invokeFixture(page,'result',(await last(page,'term_start')).id,0)
})

test('directory picker cancellation starts no scan and selected path is passed to native analyze',async t=>{
  const page=await open(t)
  await nav(page,'analyze')
  await textVisible(page,'Applications')
  const before=await count(page,'query','analyze')
  const picker=page.getByTestId('analyze-directory-picker')
  await picker.click()
  await waitCount(page,'choose_directory',1)
  await page.waitForFunction(()=>!document.querySelector('[data-testid="analyze-directory-picker"]')?.disabled)
  assert.equal(await count(page,'query','analyze'),before,'Cancel picker must preserve prior scan and not start another')
  assert.ok((await last(page,'choose_directory')).prompt,'Native picker receives a localized prompt')
  await invokeFixture(page,'set','directory','/Fixture')
  await picker.click()
  await waitCount(page,'choose_directory',2)
  await waitCount(page,'query',before+1,'analyze')
  await textVisible(page,'Projects')
  assert.equal((await last(page,'query')).query.path,'/Fixture')
  assert.equal(await page.getByTestId('analyze-path').innerText(),'/Fixture')
})

test('standalone Mole CLI shows independent versions, explicit install/update, and re-detects after exit',async t=>{
  const page=await open(t)
  await nav(page,'settings')
  const bundled = page.locator('.setting-row').filter({ has: page.getByText('内置 Mole 引擎', { exact: true }) }).locator('.settings-value')
  await bundled.waitFor()
  assert.equal(await bundled.innerText(), fixture.engine.version)
  await textVisible(page.locator('.cli-versions-head'), fixture.cliLatest.version)
  await textVisible(page,'未检测到独立 CLI')
  const install=page.getByTestId('cli-install')
  await install.click()
  await safeFocus(page)
  assert.equal(await count(page,'term_start'),0,'no CLI operation before explicit confirmation')
  await page.keyboard.press('Escape')
  assert.equal(await count(page,'term_start'),0)
  await install.click()
  await modal(page).getByRole('button',{name:'安装 Mole CLI'}).click()
  await waitCount(page,'term_start',1)
  const first=await last(page,'term_start')
  assert.deepEqual(first.task,{kind:'moleCliManage',request:{action:'install',manager:'homebrew',path:'/opt/homebrew/bin/brew',version:null}})
  await invokeFixture(page,'set','cliLocal',{brewPath:'/opt/homebrew/bin/brew',installations:[{path:'/opt/homebrew/bin/mole',version:'1.70.0',manager:'homebrew',canUpdate:true}]})
  await invokeFixture(page,'result',first.id,0)
  await textVisible(page,'1.70.0')
  await page.getByTestId('cli-update').click()
  await safeFocus(page)
  assert.equal(await count(page,'term_start'),1)
  await modal(page).getByRole('button',{name:'更新 Mole CLI'}).click()
  await waitCount(page,'term_start',2)
  const second=await last(page,'term_start')
  assert.deepEqual(second.task,{kind:'moleCliManage',request:{action:'update',manager:'homebrew',path:'/opt/homebrew/bin/mole',version:'1.70.0'}})
  await invokeFixture(page,'set','cliLocal',{brewPath:'/opt/homebrew/bin/brew',installations:[{path:'/opt/homebrew/bin/mole',version:'1.78.0',manager:'homebrew',canUpdate:true}]})
  await invokeFixture(page,'result',second.id,0)
  await textVisible(page,'已是当前渠道最新版')
  assert.equal(await page.getByTestId('cli-update').count(),0)
  assert.equal(await bundled.innerText(), fixture.engine.version)
})

test('analysis preserves the path across previews and refreshes the whole trail after a real task', async t => {
  const page = await open(t)
  await nav(page, 'analyze')
  await button(page, 'Fixture').click()
  await textVisible(page, 'Projects')
  await nav(page, 'clean')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page, 'term_start', 1)
  await invokeFixture(page, 'result', (await last(page, 'term_start')).id, 0)
  await nav(page, 'analyze')
  await textVisible(page, 'Projects')
  assert.equal(await count(page, 'query', 'analyze'), 2)
  await nav(page, 'clean')
  await page.getByTestId('maintenance-run').click()
  await modal(page).getByRole('checkbox').check()
  await modal(page).getByRole('button', { name: /开始清理/ }).click()
  await waitCount(page, 'term_start', 2)
  const run = await last(page, 'term_start')
  assert.equal(run.task.dryRun, false)
  await invokeFixture(page, 'result', run.id, 0)
  await page.getByRole('button', { name: /关闭输出/ }).click()
  await nav(page, 'analyze')
  await waitCount(page, 'query', 3, 'analyze')
  assert.equal((await last(page, 'query')).query.path, '/Fixture')
  await textVisible(page, 'Projects')
  await invokeFixture(page, 'nextError', 'query:analyze', 'Overview unavailable')
  await button(page, '后退').click()
  await button(page, '重试').click()
  await button(page, 'Fixture').waitFor()
  assert.ok(await button(page, '后退').isDisabled())
  assert.equal(await count(page, 'query', 'analyze'), 5)
})

test('retrying a failed directory navigation adds exactly one back entry', async t => {
  const page = await open(t)
  await nav(page, 'analyze')
  await button(page, 'Fixture').waitFor()
  await invokeFixture(page, 'nextError', 'query:analyze', 'Directory unavailable')
  await button(page, 'Fixture').click()
  await button(page, '重试').click()
  await textVisible(page, 'Projects')
  await button(page, '后退').click()
  await button(page, 'Fixture').waitFor()
  assert.ok(await button(page, '后退').isDisabled())
  assert.equal(await count(page, 'query', 'analyze'), 3)
})

test('large scans page after filtering and sorting, and ignore background progress renders', async t => {
  const page = await open(t, { holds: ['update_download'] })
  await nav(page, 'settings')
  await button(page, '检查更新').click()
  await page.getByRole('button', { name: /^下载/ }).first().click()
  await waitCount(page, 'update_download', 1)
  const entries = Array.from({ length: 1000 }, (_, i) => ({
    path: '/Big/file' + i, name: 'file' + i, is_dir: false, size: 1000 + i, scan_status: 'complete',
  }))
  await invokeFixture(page, 'set', 'analysis', {
    path: '/Big', overview: false, scan_status: 'complete', total_size: 1499500, entries,
  })
  await nav(page, 'analyze')
  await button(page, 'Fixture').waitFor()
  await page.getByTestId('analyze-path-input').fill('/Big')
  await page.getByTestId('analyze-path-submit').click()
  const rows = page.locator('.data-analysis-table tr')
  await textVisible(page, 'file999')
  assert.equal(await rows.count(), 100)
  assert.match(await rows.first().innerText(), /file999/)
  await button(page, '下一页').last().click()
  assert.match(await rows.first().innerText(), /file899/)
  await page.locator('.data-filterbar select').last().selectOption('name')
  assert.match(await rows.first().innerText(), /file0/)
  await button(page, '下一页').first().click()
  const search = page.getByRole('textbox', { name: '搜索名称或路径' })
  await search.fill('file999')
  await textVisible(page, 'file999')
  assert.equal(await rows.count(), 1)
  await search.fill('')
  await rows.nth(99).waitFor({ state: 'attached' })
  assert.equal(await count(page, 'query', 'analyze'), 2)
  // Count the same per-row percentage formatting used by this built frontend.
  const formats = await page.evaluate(async () => {
    const original = Number.prototype.toFixed
    let calls = 0
    Number.prototype.toFixed = function (digits) {
      if (digits === 1 && this > 0 && this < 1) calls++
      return original.call(this, digits)
    }
    try {
      for (let i = 1; i <= 20; i++) {
        window.fixture.emit('update-progress', [i * 100000, 10000000])
        await new Promise(requestAnimationFrame)
      }
      await new Promise(requestAnimationFrame)
      return calls
    } finally {
      Number.prototype.toFixed = original
    }
  })
  assert.equal(formats, 0)
  await nav(page, 'settings')
  await page.locator('progress[value="2000000"]').waitFor()
  await invokeFixture(page, 'release', 'update_download')
})

test('uninstall shares icon observation and sums decimal Mole units and explicit IEC units', async t => {
  const page = await open(t)
  await page.evaluate(() => {
    window.iconObservers = 0
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(callback, options) {
        super(callback, options)
        if (options?.root?.classList.contains('maintenance-table-scroll')) window.iconObservers++
      }
    }
  })
  const apps = fixture.apps.map((app, i) => ({ ...app, size: ['500MB', '500 MB', '1GiB', '--'][i] }))
  await invokeFixture(page, 'set', 'apps', apps)
  await nav(page, 'uninstall')
  await page.locator('.maintenance-app-icon img').waitFor()
  assert.equal(await page.evaluate(() => window.iconObservers), 1)
  const selection = page.getByTestId('uninstall-selection')
  await page.getByRole('checkbox', { name: /Same Editor/ }).first().check()
  await page.getByRole('checkbox', { name: /Same Editor/ }).last().check()
  assert.match(await selection.innerText(), /1\.0 GB/)
  await page.getByRole('checkbox', { name: /Developer Demo/ }).check()
  assert.match(await selection.innerText(), /2\.1 GB/)
  await noTask(page)
})

test('concurrent history visits share a read, then a later visit retries after failure', async t => {
  const page = await open(t, { holds: ['query:history'] })
  await nav(page, 'history')
  await waitCount(page, 'query', 1, 'history')
  await nav(page, 'clean')
  await nav(page, 'history')
  await invokeFixture(page, 'release', 'query:history', 'History unavailable')
  await textVisible(page, 'History unavailable')
  assert.equal(await count(page, 'query', 'history'), 1)
  await nav(page, 'clean')
  await nav(page, 'history')
  await page.getByTestId('history-command-filter').waitFor()
  assert.equal(await count(page, 'query', 'history'), 2)
})

test('an interrupted real task refreshes analysis even while a scan is pending', async t => {
  const page = await open(t)
  await nav(page, 'optimize')
  await page.getByTestId('maintenance-preview').click()
  await waitCount(page, 'term_start', 1)
  await invokeFixture(page, 'result', (await last(page, 'term_start')).id, 0)
  await page.getByTestId('maintenance-run').click()
  await modal(page).getByRole('checkbox').check()
  await modal(page).getByRole('button', { name: '开始优化', exact: true }).click()
  await waitCount(page, 'term_start', 2)
  const task = await last(page, 'term_start')
  await invokeFixture(page, 'hold', 'query:analyze')
  await nav(page, 'analyze')
  await waitCount(page, 'query', 1, 'analyze')
  await invokeFixture(page, 'result', task.id, 130)
  await waitCount(page, 'cancel_scan', 1)
  await button(page, 'Fixture').waitFor()
  assert.equal(await count(page, 'query', 'analyze'), 2)
})

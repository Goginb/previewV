import React, { useEffect, useRef, useState } from 'react'
import type { SceneExport } from '../utils/sceneDrawings'
import type { DeliveryPlan, DeliveryResult } from '../utils/reviewDelivery'

export function SendReview({directory,scene,close}:{directory:string;scene:SceneExport;close():void}) {
  const [plan,setPlan]=useState<DeliveryPlan>(), [error,setError]=useState(''), [sending,setSending]=useState(false)
  const [results,setResults]=useState<DeliveryResult[]>(),[statuses,setStatuses]=useState<Record<string,number|null>>({})
  const [destinations,setDestinations]=useState<Record<string,number>>({})
  const [repeat,setRepeat]=useState(false), lock=useRef(false)
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    ref.current?.showModal()
    let live=true
    setPlan(undefined);setError('');setStatuses({});setRepeat(false)
    window.electronAPI!.projectAPI.prepareReviewDelivery(directory,scene,destinations).then(p=>{if(live)setPlan(p)},e=>{if(live)setError(e.message)})
    return ()=>{live=false}
  },[directory,scene,destinations])
  const targets=plan?.targets.filter(t=>!t.error) ?? []
  const normalize=(name:string)=>name.trim().toLocaleLowerCase('ru')
  const common=(targets[0]?.options ?? []).map(o=>o.name).filter(name=>targets.every(t=>t.options?.some(x=>normalize(x.name)===normalize(name))))
  const workTypes=(targets[0]?.destinations ?? []).map(o=>o.name).filter(name=>targets.every(t=>t.destinations?.some(x=>x.name===name)))
  const assignStatus=(name:string)=>setStatuses(Object.fromEntries(targets.map(t=>[t.id,t.options?.find(o=>normalize(o.name)===normalize(name))?.id ?? null])))
  const rework=common.find(n=>normalize(n)==='на доработку')
  const duplicates=targets.reduce((sum,t)=>sum+Object.values(t.counts ?? {}).filter(Boolean).length,0)
  const choices=targets.map(t=>({id:t.id,status:statuses[t.id] ?? null,repeat}))
  const sendable=!targets.some(t=>t.needsTarget || !t.task) && targets.some(t=>Object.values(t.counts ?? {}).some(n=>!n) || repeat || statuses[t.id]!=null)
  async function send() {
    if(!plan || lock.current || !sendable) return
    lock.current=true;setSending(true)
    try {
      const sent=await window.electronAPI!.projectAPI.sendReviewDelivery(plan.token,choices)
      setResults([...sent,...plan.targets.filter(t=>t.error)])
    }
    catch(e){setError(e instanceof Error?e.message:String(e))}
    finally {setSending(false);lock.current=false}
  }
  return <dialog ref={ref} className="send-review" aria-label="Отправка в Cerebro" onCancel={e=>{e.preventDefault();if(!sending)close()}}>
    <h3>Комментарии в Cerebro</h3>
    {!plan && !error && <p role="status">Проверяю задачи, статусы и предыдущие отправки…</p>}
    {error && <p role="alert">{error}</p>}
    {plan && !results && <>
      {targets.length>1 && workTypes.length>0 && <label>Задача для всех <select aria-label="Задача для всех" value="" disabled={sending}
        onChange={e=>{const name=e.target.value;setDestinations(Object.fromEntries(targets.map(t=>[t.id,t.destinations!.find(d=>d.name===name)!.id])))}}>
        <option value="">Выбрать…</option>{workTypes.map(n=><option key={n}>{n}</option>)}</select></label>}
      {targets.length>1 && <label>Статус для всех <select aria-label="Статус для всех" value={common.find(n=>targets.every(t=>t.options?.find(o=>o.id===statuses[t.id])?.name===n)) ?? ''} disabled={sending}
        onChange={e=>assignStatus(e.target.value)}><option value="">По шотам</option>{common.map(n=><option value={n} key={n}>{n}</option>)}</select></label>}
      {targets.length>1 && rework && <button type="button" data-all-rework disabled={sending} onClick={()=>assignStatus(rework)}>Всем на доработку</button>}
      <div className="send-targets">{plan.targets.map(t=><div key={t.id}><strong title={t.path}>{t.name}</strong>
        {(t.destinations?.length ?? 0)>0 && <select aria-label={'Задача '+t.name} value={t.task ?? ''} disabled={sending}
          onChange={e=>setDestinations({...destinations,[t.id]:+e.target.value})}>
          {t.needsTarget && <option value="">Выберите подзадачу…</option>}
          {t.destinations!.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select>}
        {t.source && <small title={t.source}>{t.source}</small>}
        {t.error ? <span role="alert">{t.error}</span> : !t.needsTarget && <select aria-label={'Статус '+t.name} value={statuses[t.id] ?? ''} disabled={sending}
          onChange={e=>setStatuses({...statuses,[t.id]:e.target.value ? +e.target.value : null})}>
          <option value="">Оставить текущий статус</option>{t.options?.map(o=><option value={o.id} key={o.id}>{o.name}</option>)}</select>}
        {Object.values(t.counts ?? {}).some(Boolean) && <small>Уже отправлено</small>}</div>)}</div>
      {duplicates>0 && <label className="repeat-question"><input type="checkbox" checked={repeat} disabled={sending} onChange={e=>setRepeat(e.target.checked)}/>
        Уже отправлено пометок: {duplicates}. Отправить их повторно?</label>}
      <button data-confirm-send disabled={!sendable || sending || !!error} onClick={()=>void send()}>{sending?'Отправляю…':'Отправить'}</button>
    </>}
    {results && <div role="status">{results.map(r=><p key={r.id}>{r.name} · {r.error || ('Отправлено пометок: '+r.sent+(r.status!=null?' · статус применён':''))}</p>)}</div>}
    <button disabled={sending} onClick={close}>Закрыть</button>
  </dialog>
}

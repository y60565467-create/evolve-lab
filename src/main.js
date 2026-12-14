import * as T from '../vendor/three.module.min.js'
import {readWorld,walker} from './world.js'
import {buildScene} from './architecture.js'

const $=id=>document.getElementById(id)
const sceneCanvas=$('scene'),pixel=$('reference'),message=$('message')
const keys=new Set()
async function start(){
  const world=await readWorld()
  const {levels,bounds:b,plan}=world,top=levels.length
  const visitor=walker(world),p=visitor.p
  let mode='orbit',floor=0,night=false,ref,refPromise,dirty=true,drag
  let yaw,elevation,zoom
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(35,1,.035,135)
  const renderer=new T.WebGLRenderer({canvas:sceneCanvas,antialias:true,alpha:true})
  renderer.shadowMap.enabled=true
  renderer.shadowMap.type=T.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate=false
  const sun=new T.DirectionalLight(0xffedd0,2.2)
  const sky=new T.HemisphereLight(0xfff9e9,0xe6d3c2,1.65)
  const rim=new T.DirectionalLight(0xc0deff,.65)
  const center=new T.Vector3(b.x+b.widthM/2,0,b.z+b.lengthM/2)
  sun.target.position.copy(center)
  sun.position.copy(center).add(new T.Vector3(8,16,10))
  sun.castShadow=true
  sun.shadow.mapSize.set(2048,2048)
  Object.assign(sun.shadow.camera,{left:-11,right:11,bottom:-11,top:11,near:.3,far:44})
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias=-.00018;sun.shadow.normalBias=.015
  rim.position.set(-6,6,-8)
  scene.add(sun,sun.target,sky,rim)
  const lights=levels.map(f=>{
    const light=new T.PointLight(0xffbb70,9,5,1.6)
    light.position.set(center.x+.5,f.elevationY+2.15,center.z)
    scene.add(light)
    return light
  })
  const building=await buildScene(scene,world)
  const ray=new T.Raycaster()
  const touch=matchMedia('(pointer:coarse)').matches||navigator.maxTouchPoints>0
  function resize(){
    cam.aspect=innerWidth/innerHeight
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.8))
    renderer.setSize(innerWidth,innerHeight,false)
    cam.updateProjectionMatrix()
    dirty=true
  }
  addEventListener('resize',resize)
  resize()
  function resetView(){
    yaw=.64;elevation=floor?.91:.49;zoom=1
  }
  function camera(){
    if(mode==='walk'){
      cam.position.set(p.x,p.y+(p.seat?p.seat.seatHeight+.7:1.62),p.z)
      cam.rotation.set(p.pitch,p.yaw,0,'YXZ')
      return
    }
    const aim=center.clone()
    aim.y=floor?levels[floor-1].elevationY+.46:plan.roof.elevationY*.37
    aim.x+=floor?0:.8;aim.z+=floor?0:.61
    const distance=Math.max(floor?20.8:38,(floor?15.8:26)/cam.aspect)/zoom
    cam.position.setFromSphericalCoords(distance,Math.PI/2-elevation,yaw).add(aim)
    cam.lookAt(aim)
  }
  function illuminate(){
    document.body.classList.toggle('night',night)
    $('light').setAttribute('aria-pressed',night)
    sky.color.set(night?0x657cbf:0xfff9e9)
    sky.groundColor.set(night?0xa28091:0xe6d3c2)
    sky.intensity=night?.74:1.56
    sun.intensity=night?.48:2.15
    sun.color.set(night?0x9fc5ff:0xffedd0)
    rim.intensity=night?.48:.68
    lights.forEach((light,i)=>{
      light.visible=mode==='walk'||!floor||i<floor
      light.intensity=night?19:5
    })
    ref?.setTimeOfDay(night?'night':'day')
    dirty=true
  }
  function paintButtons(n){
    for(const el of document.querySelectorAll('[data-level]')){
      el.setAttribute('aria-pressed',+el.dataset.level===n)
      el.hidden=mode==='walk'&&el.dataset.level==='0'
    }
  }
  function refresh(){
    keys.clear();drag=null
    document.body.dataset.mode=mode
    pixel.hidden=mode!=='ref';sceneCanvas.hidden=!pixel.hidden
    $('move').hidden=mode!=='walk'||!touch
    $('inspect').hidden=$('seat').hidden=true
    for(const el of document.querySelectorAll('[data-mode]'))el.setAttribute('aria-pressed',el.dataset.mode===mode)
    paintButtons(floor)
    const help=mode==='walk'?(touch?'ใช้ลูกศรเดิน · ลากเพื่อมองรอบตัว':'WASD เดิน · ลากเมาส์หรือใช้ลูกศรมองรอบตัว · E นั่ง/ลุก · Esc กลับ 3D'):
      mode==='ref'?'ลากเพื่อเลื่อนผัง · เลื่อนล้อเพื่อซูม':'ลากเพื่อหมุน · เลื่อนล้อเพื่อซูม · เลือกชั้นแล้วแตะเฟอร์นิเจอร์'
    $('hint').textContent=help
    if(ref){
      ref.setPaused(mode!=='ref')
      if(mode==='ref'){
        ref.setFloorMode(floor===top?'roof':floor||'all')
        ref.setCutaway(floor&&floor!==top?'auto':'show')
        ref.renderNow()
        ref.focusAll()
        ref.setZoom(ref.camera.zoom*.86)
      }
    }
    building.show(floor,mode==='walk')
    cam.fov=mode==='walk'?65:35;cam.updateProjectionMatrix()
    illuminate()
    renderer.shadowMap.needsUpdate=true
    dirty=true
  }
  async function change(next){
    if(next===mode)return
    if(next==='ref'&&!ref){
      message.hidden=false;message.textContent='กำลังเปิดผัง 2.5D…'
      refPromise??=import('../reference/renderer.js').then(m=>m.initModularLab(pixel,{assetBase:'./assets',dataBase:'./data'}))
      try{
        ref=await refPromise;ref.setClickToMove(false);ref.interaction.autonomous=false
        ref.interaction.actorList=[]
        message.hidden=true
      }catch(err){fail(err);return}
    }
    if(mode==='walk'){
      floor=p.floor;visitor.leave()
    }
    mode=next
    if(mode==='walk'){
      if(floor&&floor!==p.floor)visitor.spawn(floor)
      floor=p.floor
    }else resetView()
    refresh()
  }
  for(const el of document.querySelectorAll('[data-mode]'))el.onclick=()=>change(el.dataset.mode)
  for(let n=0;n<=top;n++){
    const button=document.createElement('button')
    button.dataset.level=n
    button.textContent=n===0?'ทั้งอาคาร':n===top?'ดาดฟ้า':'ชั้น '+n
    button.title=b.floorNames[n-1]||button.textContent
    button.onclick=()=>{
      floor=n
      if(mode==='walk')visitor.spawn(n||1)
      resetView();refresh()
    }
    $('levels').append(button)
  }
  $('light').onclick=()=>{night=!night;illuminate()}
  $('home').onclick=()=>{
    if(mode==='walk')visitor.spawn(p.floor)
    else {floor=0;resetView()}
    refresh()
  }
  $('seat').onclick=visitor.sit
  $('close').onclick=()=>{$('inspect').hidden=true}
  function inspect(e){
    if(!floor)return
    ray.setFromCamera({x:e.clientX/innerWidth*2-1,y:1-e.clientY/innerHeight*2},cam)
    const hit=ray.intersectObjects(building.props.filter(g=>g.userData.floor===floor),true)[0]
    $('inspect').hidden=!hit
    if(!hit)return
    let obj=hit.object
    while(!obj.userData.id)obj=obj.parent
    const item=world.byId.get(obj.userData.id)
    $('name').textContent=item.label
    $('detail').textContent=[item.size.w,item.size.l,item.size.h].join(' × ')+' ม.   ·   '+(floor===top?'ดาดฟ้า':'ชั้น '+floor)
  }
  sceneCanvas.onpointerdown=e=>{
    sceneCanvas.setPointerCapture(e.pointerId)
    drag={x:e.clientX,y:e.clientY,id:e.pointerId,d:0}
  }
  sceneCanvas.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    drag.d+=Math.hypot(dx,dy);drag.x=e.clientX;drag.y=e.clientY
    if(mode==='walk'){
      p.yaw-=dx*.005;p.pitch=T.MathUtils.clamp(p.pitch-dy*.005,-1.45,1.45)
    }else{
      yaw-=dx*.008;elevation=T.MathUtils.clamp(elevation+dy*.006,.055,1.53)
    }
    dirty=true
  }
  sceneCanvas.onpointerup=e=>{
    if(drag?.id===e.pointerId&&drag.d<5&&mode==='orbit')inspect(e)
    drag=null
  }
  sceneCanvas.onpointercancel=()=>{drag=null}
  sceneCanvas.onwheel=e=>{
    if(mode!=='orbit')return
    e.preventDefault()
    zoom=T.MathUtils.clamp(zoom*Math.exp(-e.deltaY*.001),.53,2.3)
    dirty=true
  }
  addEventListener('keydown',e=>{
    if(mode!=='walk'||e.altKey||e.ctrlKey||e.metaKey)return
    if(e.code==='Escape')change('orbit')
    if(e.code==='KeyE'&&!e.repeat)visitor.sit()
    if(e.code.startsWith('Arrow'))e.preventDefault()
    keys.add(e.code)
  })
  addEventListener('keyup',e=>keys.delete(e.code))
  addEventListener('blur',()=>keys.clear())
  for(const button of document.querySelectorAll('[data-key]')){
    button.onpointerdown=e=>{button.setPointerCapture(e.pointerId);keys.add(button.dataset.key)}
    button.onlostpointercapture=()=>keys.delete(button.dataset.key)
  }
  function update(dt){
    const axis=(plus,minus)=>Number(keys.has(plus))-Number(keys.has(minus))
    p.yaw+=axis('ArrowLeft','ArrowRight')*dt*1.95
    p.pitch=T.MathUtils.clamp(p.pitch+axis('ArrowUp','ArrowDown')*dt*1.65,-1.45,1.45)
    const a=axis('KeyD','KeyA'),f=axis('KeyW','KeyS')
    const step=dt*(p.flight?1.42:2.1)/Math.max(1,Math.hypot(a,f))
    if(a||f)visitor.walk((a*Math.cos(p.yaw)-f*Math.sin(p.yaw))*step,(-a*Math.sin(p.yaw)-f*Math.cos(p.yaw))*step)
    if(floor!==p.floor){floor=p.floor;paintButtons(floor)}
    const near=visitor.nearest()
    $('seat').hidden=!near&&!p.seat
    const label=p.seat?'ลุกขึ้น':near?'นั่ง'+near.label:''
    if($('seat').textContent!==label)$('seat').textContent=label
    building.updateDoors(p,true,dt)
  }
  let last=performance.now()
  function frame(t){
    const dt=Math.min(.06,(t-last)/1000);last=t
    if(mode==='ref'||document.hidden||(!dirty&&mode!=='walk'))return
    if(mode==='walk')update(dt)
    else building.updateDoors(p,false,2)
    camera();renderer.render(scene,cam);dirty=false
  }
  sceneCanvas.addEventListener('webglcontextlost',e=>{e.preventDefault();message.textContent='กำลังเชื่อมต่อกราฟิกใหม่…';message.hidden=false})
  sceneCanvas.addEventListener('webglcontextrestored',()=>{message.hidden=true;refresh()})
  const requested=new URLSearchParams(location.search)
  floor=T.MathUtils.clamp(parseInt(requested.get('floor'))||0,0,top)
  resetView();refresh()
  message.hidden=true
  renderer.setAnimationLoop(frame)
  if(['walk','ref'].includes(requested.get('view')))await change(requested.get('view'))
}
function fail(error){
  console.error(error)
  message.hidden=false
  message.textContent='เปิดฉากไม่ได้ · '+error.message
}
start().catch(fail)

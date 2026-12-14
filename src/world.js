const load = async path => {
  const response = await fetch('./data/' + path, {cache:'no-store'})
  if (!response.ok) throw Error(path + ' · ' + response.status)
  return response.json()
}

export async function readWorld() {
  const [plan,catalog,themes] = await Promise.all([
    load('buildings/pixel-brew.json'), load('furniture.json'), load('themes.json')
  ])
  const bounds=plan.buildingBounds
  const floors=Array.from({length:bounds.floors},(_,i)=>plan['floor_'+(i+1)])
  const levels=[...floors, {...plan.roof, floor:floors.length+1}]
  const stairs=floors.map(f=>f.stairs).filter(Boolean)
  const walls=[], doors=[], items=[], obstacles=[]
  function block(floor,x,z,w,l,id) { obstacles.push({floor,x,z,w,l,id}) }
  for (const f of floors) {
    for(const side of ['back','front']) for(const cell of f.walls[side]){
      const alongX=cell.side==='se'
      const x=cell.x+(alongX?.5:0), z=cell.z+(alongX?0:.5)
      const wall={...cell,x,z,alongX,side,floor:f.floor,base:f.elevationY,h:f.heightM}
      walls.push(wall)
      if(cell.variant==='door') doors.push({...wall,id:cell.doorId})
      else block(f.floor,x,z,alongX?1:.12,alongX?.12:1)
    }
  }
  const byId=new Map()
  for(const entry of [...plan.furniture,...plan.roof.terrace]){
    const def=catalog.items[entry.catalogId]
    if (!def?.model || byId.has(entry.id)) throw Error('ตรวจรหัสโมเดล '+entry.id)
    const size=entry.dimensionsM || def.dimensionsM
    const {x,y,z}=entry.position
    const item={...entry,def,size,x,y,z,yaw:-(entry.rotation||0)*Math.PI/180,
      base:levels[entry.floor-1].elevationY, label:def.nameTh||entry.catalogId}
    byId.set(entry.id,item)
    items.push(item)
    if(entry.catalogId==='canopy'||y-item.base>.5||def.walkable) continue
    const turn=Math.abs(Math.sin(item.yaw))>.7,tree=entry.catalogId==='street_tree'
    block(item.floor,x,z,tree?.3:turn?size.l:size.w,tree?.3:turn?size.w:size.l,item.id)
  }
  return {plan,bounds,levels,stairs,items,byId,walls,doors,obstacles,theme:themes.themes[plan.defaultTheme]}
}

// A flight is entered at either landing. Only the active flight can affect height
// until the opposite landing is reached, even when flights overlap in plan.
export function walker(world) {
  const {plan,bounds:b,stairs,obstacles,levels}=world
  const p={pitch:0,seat:null,flight:null}
  const radius=.155
  function spawn(floor){
    leave()
    Object.assign(p,plan.viewpoints[floor-1],{floor,y:levels[floor-1].elevationY,flight:null,pitch:-.11})
  }
  function moveTo(x,z){
    const {floor}=p
    if(floor>1){
      if(x<b.x+.22||x>b.x+b.widthM-.22||z<b.z+.22||z>b.z+b.lengthM-.22)return
    } else if(x<.2||z<.2||x>plan.block.widthM-.2||z>plan.block.lengthM-.2)return
    let flight=p.flight
    if(!flight){
      let inWell=false
      for(const s of stairs){
        if(floor!==s.fromFloor&&floor!==s.toFloor)continue
        const a=s.bottomEntry,t=s.topExit
        if(z<=t.z||z>=a.z||Math.abs(x-a.x)>s.widthM/2+radius)continue
        if(Math.abs(x-a.x)>s.widthM/2-radius)return
        if(floor===s.fromFloor&&p.z>=a.z || floor===s.toFloor&&p.z<=t.z) {
          flight=s
          break
        }
        inWell=true
      }
      if(inWell&&!flight)return
    }
    if(flight){
      const {bottomEntry:a,topExit:t,widthM}=flight
      if(Math.abs(x-a.x)>widthM/2-radius)return
      const u=Math.min(1,Math.max(0,(a.z-z)/(a.z-t.z)))
      p.y=a.y+(t.y-a.y)*u
      p.floor=u<.5?flight.fromFloor:flight.toFloor
      p.flight=u===0||u===1?null:flight
    }else{
      for(const obj of obstacles){
        if(obj.floor!==floor)continue
        const dx=Math.max(0,Math.abs(obj.x-x)-obj.w/2)
        const dz=Math.max(0,Math.abs(obj.z-z)-obj.l/2)
        if(dx*dx+dz*dz<radius*radius)return
      }
    }
    p.x=x;p.z=z
  }
  function walk(dx,dz){
    if(p.seat)return
    const n=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.04))
    for(let i=0;i<n;i++){
      moveTo(p.x+dx/n,p.z)
      moveTo(p.x,p.z+dz/n)
    }
  }
  function nearest(){
    if(p.flight||p.seat)return
    let near,dist=1.18
    for(const item of world.items){
      if(item.floor!==p.floor||!item.actions?.includes('sit')||item.occupiedBy)continue
      const d=Math.hypot(p.x-item.x,p.z-item.z)
      if(d<dist){near=item;dist=d}
    }
    return near
  }
  function leave(){
    if(!p.seat)return
    p.seat.occupiedBy=null
    Object.assign(p,p.returnTo,{seat:null})
  }
  function sit(){
    if(p.seat)return leave()
    const seat=nearest()
    if(!seat)return
    p.returnTo={x:p.x,z:p.z,yaw:p.yaw,pitch:p.pitch}
    seat.occupiedBy='visitor'
    Object.assign(p,{seat,x:seat.x,z:seat.z,yaw:seat.yaw+(seat.catalogId==='sofa'?Math.PI:-Math.PI/2),pitch:-.22})
  }
  spawn(1)
  return {p,spawn,walk,sit,nearest,leave}
}

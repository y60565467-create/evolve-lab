import {box,cyl,group,sign,shadow,bulb,glass,ivory,iron,teal,oak,gold,leaf,batch} from './draw.js'
import {placeItem} from './models.js'

function street(g,plan){
  const {widthM:w,lengthM:l}=plan.block
  box(g,w/2,-.34,l/2,w+.14,.46,l+.14,iron)
  box(g,w/2,-.12,l/2,w+.07,.06,l+.07,0xcd9660)
  shadow(g,w/2,-.59,l/2,w*1.61,l*1.58)
  const palette={grass_hd:0x85aa77,road_asphalt:0x404f5e,road_crosswalk:0x404f5e,
    sidewalk_stone:0xdccfbb,patio_stone:0xd69a70,sidewalk_tactile:0xf4c04b}
  const tiles=new Map()
  for(const t of plan.foundation.tiles)for(let x=t.x0;x<t.x1;x++)for(let z=t.z0;z<t.z1;z++){
    tiles.set(x+','+z,{x:x+.5,z:z+.5,key:t.tile.split('/')[1]})
  }
  for(const {x,z,key} of tiles.values()){
    const road=key.startsWith('road'),across=x>w-2
    box(g,x,road?-.085:-.046,z,road?1:.989,.09,road?1:.989,palette[key])
    if(key==='road_crosswalk'){
      for(const j of [-.25,.25])box(g,x+(across?0:j),-.037,z+(across?j:0),across?.83:.26,.004,across?.26:.83,ivory)
    }else if(road&&x<w-2&&x%2===.5)box(g,x,-.037,l-1,.73,.005,.065,gold)
    else if(road&&z<l-2&&z%2===.5)box(g,w-1,-.037,z,.065,.005,.73,gold)
    if(key==='grass_hd'&&(x<1||z<1)){
      for(let n=0;n<4;n++)leaf(g,x+.23*Math.sin(n+x),.17,z+.22*Math.cos(n+z),.62,.48+.2*Math.sin(x+z+n),.58,[0x397c52,0x559552,0x72a644,0x91b94f][n])
    }
  }
  batch(g)
}
function slab(g,f,prev,b,roof){
  const y=f.elevationY
  const x0=b.x,x1=x0+b.widthM,z0=b.z,z1=z0+b.lengthM
  const rect=(a,c,d,e)=>{
    box(g,(a+c)/2,y-.1,(d+e)/2,c-a,.18,e-d,0xeee2d1)
    for(let z=d,i=0;z<e-.001;z+=roof?.75:.26,i++){
      const end=Math.min(e,z+(roof?.75:.26))
      const colors=roof?[0x627480,0x617381,0x647683]:[0xd89b62,0xdca46a,0xe3ad73,0xe6b37a]
      box(g,(a+c)/2,y-.008,(z+end)/2,c-a,.016,end-z-.006,colors[i%colors.length])
    }
  }
  if(prev){
    const {bottomEntry:a,topExit:t,widthM:w}=prev
    rect(x0,a.x-w/2,z0,z1);rect(a.x+w/2,x1,z0,z1)
    rect(a.x-w/2,a.x+w/2,z0,t.z);rect(a.x-w/2,a.x+w/2,a.z,z1)
  }else rect(x0,x1,z0,z1)
  for(const t of f.tiles||[])if(t.tile==='theme:kitchenFloorTile'){
    for(let x=t.x0;x<t.x1;x++)for(let z=t.z0;z<t.z1;z++){
      box(g,x+.5,y+.002,z+.5,.99,.004,.99,0xdfd5c2)
    }
  }
  if(roof){
    for(const s of [-1,1])for(const axis of [0,1]){
      const edge=group(g,(x0+x1)/2+(axis?s*b.widthM/2:0),y,(z0+z1)/2+(axis?0:s*b.lengthM/2),axis?Math.PI/2:0)
      const span=axis?b.lengthM:b.widthM
      box(edge,0,.08,0,span+.19,.16,.21,ivory)
      box(edge,0,.54,0,span,.8,.045,glass)
      box(edge,0,.96,0,span+.1,.065,.085,iron)
      for(let i=0;i<=span;i++)box(edge,i-span/2,.53,0,.045,.83,.05,iron)
    }
    const sofa=f.terrace.find(e=>e.catalogId==='sofa').position
    box(g,sofa.x,y+.007,sofa.z+.61,2.78,.013,2.05,0x3b7484)
  }
}

function stairs(g,s){
  const {bottomEntry:a,topExit:t,widthM:w,steps:n}=s
  const run=a.z-t.z,rise=t.y-a.y
  const stair=group(g,a.x,a.y,a.z)
  for(let i=0;i<n;i++){
    const y=rise*(i+1)/n,z=-run*(i+.5)/n
    box(stair,0,y-.092,z,w,.18,run/n+.006,oak)
    box(stair,0,y-.014,z,w+.018,.028,run/n+.018,0xf2c083)
    if(i%3===0)for(const side of [-1,1])box(stair,side*(w/2-.018),y+.43,z,.036,.86,.036,iron)
  }
  for(const d of [-1,1])for(const h of [-.09,.94]){
    box(stair,d*(w/2-.02),rise/2+h,-run/2,.056,.068,Math.hypot(run,rise),h<0?iron:oak).rotation.x=Math.atan2(rise,run)
  }
}
function windowBay(parent,cell,palette,sliding){
  const {x,z,base,h,variant,alongX}=cell
  const g=group(parent,x,base,z,alongX?0:Math.PI/2)
  const color=palette.wallLight, cap=h-.46
  box(g,0,h-.28,0,1,.36,.22,color)
  box(g,0,h-.056,0,1,.088,.31,iron)
  box(g,0,cap+.02,0,1,.065,.265,oak)
  if(variant==='solid'){
    box(g,0,cap/2,0,1,cap,.19,color)
    if(cell.side==='front'){
      for(let j=-3;j<=3;j++)box(g,j*.135,cap/2,.123,.085,cap,.082,oak)
      box(g,0,.12,0,1,.24,.35,iron)
    }
    return
  }
  const sill=variant==='door'?0:variant==='window'?.83:.18
  if(sill){
    box(g,0,sill/2,0,1,sill,.19,color)
    box(g,0,sill,0,1,.075,.305,iron)
  }
  for(const d of [-1,1])box(g,.478*d,cap/2,0,.048,cap,.164,iron)
  const pane=group(g)
  if(variant==='door'){
    sliding.push({pane,x,z,floor:cell.floor})
    for(const d of [-1,1])box(pane,d*.44,1.07,0,.061,2.14,.085,oak)
    box(pane,.31,1.07,.054,.036,.53,.085,gold)
    box(pane,0,.041,0,.92,.082,.094,iron)
  }
  box(pane,0,(2.14+sill)/2,0,.91,2.14-sill,.026,glass)
  box(g,0,2.14,0,.98,.066,.129,iron)
  box(g,0,(cap+2.14)/2,0,.92,cap-2.14,.03,glass)
  if(variant==='window')box(g,0,1.5,0,.04,1.28,.085,iron)
}
function fitting(parent,a){
  const side=a.type==='awning'||a.type.endsWith('_sw')||a.type==='sign'
  const g=group(parent,a.x,a.y,a.z,side?Math.PI/2:0)
  if(a.type.startsWith('awning')){
    const center=side?-1:1
    for(let j=0;j<10;j++){
      const x=center-.9+j*.2,c=j%2?ivory:teal
      box(g,x,-.126,.523,.201,.055,1.085,c).rotation.x=.245
      box(g,x,-.32,1.033,.201,.174,.055,c)
    }
  }else if(a.type.startsWith('balcony')){
    const x=side?-.5:.5
    box(g,x,.05,.13,1,.1,.45,ivory)
    box(g,x,.48,.32,1,.82,.024,glass)
    box(g,x,.89,.32,1,.065,.065,oak)
    for(const d of [-1,1])box(g,x+d*.48,.48,.32,.038,.84,.044,iron)
  }else if(a.type==='sign'){
    box(g,0,0,.46,.07,.072,1,iron)
    const plate=group(g,0,-.41,.645,-Math.PI/2)
    box(plate,0,0,0,.74,.74,.09,teal)
    sign(plate,0,0,.051,.73,.73,'P B|CAFÉ',teal)
    sign(plate,0,0,-.051,.73,.73,'P B|CAFÉ',teal,ivory,Math.PI)
  }else if(a.type==='ac_unit'){
    box(g,0,0,0,.68,.52,.89,0xc4ced4)
    for(let j=-2;j<=2;j++)box(g,-.345,j*.071,0,.022,.032,.67,iron)
  }
}

export async function buildScene(scene,world){
  const {plan,levels,bounds:b,theme}=world
  street(group(scene),plan)
  const sliding=[],pending=[],layers=[]
  for(const [index,f] of levels.entries()){
    const roof=f.floor>b.floors,y=f.elevationY
    const root=group(scene),fixed=group(root),front=group(root),doors=group(root),ceiling=group(root)
    layers.push({root,front,doors,ceiling})
    slab(fixed,f,levels[index-1]?.stairs,b,roof)
    if(f.stairs)stairs(fixed,f.stairs)
    if(!roof){
      for(const cell of world.walls.filter(w=>w.floor===f.floor)){
        windowBay(cell.variant==='door'?doors:cell.side==='front'?front:fixed,cell,theme.palette,sliding)
      }
      for(const a of f.exteriorAttachments||[])fitting(a.cutawayGroup==='front'?front:fixed,a)
      for(const x of [5.25,6.5,7.75]){
        const z=index===0?4.26:5.2
        cyl(ceiling,x,y+2.59,z,.022,.52,.022,iron)
        cyl(ceiling,x,y+2.34,z,.35,.15,.35,teal)
        cyl(ceiling,x,y+2.245,z,.27,.059,.27,bulb)
      }
      const zone=plan.activityZones.find(a=>a.floor===f.floor)
      const label=index===0?'PIXEL  BREW    /    COFFEE   &   BAKERY':index===1?'02    /    WORKSPACE':'03    /    '+zone.nameTh
      sign(fixed,b.x+b.widthM/2,y+2.23,b.z+.15,3.25,.43,label,teal)
      if(index===0){
        const back=group(fixed,b.x+b.widthM/2+ .55,y,b.z+.18)
        for(const d of [-1,1]){
          const x=d*.61
          box(back,x,1.48,0,1.16,.86,.08,oak)
          sign(back,x,1.48,.045,1.10,.8,d<0?'ESPRESSO|Americano   65|Latte   80|Flat White   85':'BAKERY|Croissant   75|Canelé   60|Brioche   55',iron)
        }
        for(const height of [1.28,1.85]){
          box(back,2.07,height,0,1.45,.055,.25,oak)
          for(let i=0;i<5;i++){
            const x=1.54+i*.26
            cyl(back,x,height+.16,0,.155,.26,.155,i%2?teal:ivory)
            cyl(back,x,height+.30,0,.16,.04,.16,gold)
          }
        }
        const face=group(front,b.x+b.widthM/2,y+f.heightM-.26,b.z+b.lengthM+.22)
        box(face,0,0,0,4.26,.48,.17,teal)
        sign(face,0,0,.091,4.21,.47,'P I X E L   B R E W',teal,ivory)
        const east=group(front,b.x+b.widthM+.2,y+f.heightM-.26,b.z+b.lengthM/2,Math.PI/2)
        box(east,0,0,0,2.68,.46,.18,teal)
        sign(east,0,0,.096,2.63,.45,'COFFEE   &   CO.',teal,ivory)
      }else{
        const art=group(fixed,b.x+.13,y+1.61,b.z+2.4,Math.PI/2)
        box(art,0,0,0,.86,1.26,.06,oak)
        box(art,0,0,.037,.77,1.17,.024,ivory)
        cyl(art,0,.11,.056,.58,.012,.58,index===1?teal:0xcd6c43).rotation.x=Math.PI/2
        for(let j=0;j<4;j++)box(art,0,-.1-j*.083,.069,.66,.038,.01,index===1?gold:iron)
      }
    }
    for(const item of world.items.filter(obj=>obj.floor===f.floor)){
      pending.push(placeItem(root,item))
    }
    batch(fixed);batch(front);batch(ceiling)
  }
  const props=await Promise.all(pending)
  function show(floor,pov){
    layers.forEach(({root,front,doors,ceiling},i)=>{
      root.visible=pov||!floor||i<floor
      front.visible=doors.visible=ceiling.visible=pov||i+1!==floor
    })
  }
  function updateDoors(p,walking,dt){
    for(const door of sliding){
      const opened=walking&&p.floor===door.floor&&Math.hypot(p.x-door.x,p.z-door.z)<1.36
      door.pane.position.x+=((opened?-.96:0)-door.pane.position.x)*(1-Math.exp(-12*dt))
      door.pane.position.z=door.pane.position.x*-.11
    }
  }
  return {props,show,updateDoors}
}

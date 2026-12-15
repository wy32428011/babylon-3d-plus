import { Animation } from '@babylonjs/core/Animations/animation.js';
import { AnimationGroup } from '@babylonjs/core/Animations/animationGroup.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AssetContainer, TransformNode } from '@babylonjs/core';
import { identifyManualRoamHumanoid, MANUAL_ROAM_HUMANOID_PARENTS } from '../../../electron/shared/manualRoamHumanoid.ts';

export type ManualRoamRigBinding={
  joints:ReadonlyMap<string,TransformNode>;automatic:boolean;facingYaw:number;warnings:readonly string[];legLength:number;
  metadataSource?:'embedded'|'detected';
  /** 仅供加载时世界姿态烘焙使用，包含当前外层变换；对外朝向只使用facingYaw。 */
  referenceYaw?:number;
  /** 校准前实际站姿的脚底上方；inverse bind不一定等于GLTF节点初始姿态。 */
  footReferenceUp?:ReadonlyMap<string,Vector3>;
};
const endpoint:Record<string,string>={Hips:'Spine',Spine:'Spine1',Spine1:'Spine2',Spine2:'Neck',Neck:'Head'};
for(const side of ['Left','Right'])for(const [part,child] of Object.entries({Shoulder:'Arm',Arm:'ForeArm',ForeArm:'Hand',UpLeg:'Leg',Leg:'Foot',Foot:'ToeBase'})){
  endpoint[side+part]=side+child;
}

export function humanoidLegLength(nodes:ReadonlyMap<string,TransformNode>):number {
  return ['Left','Right'].reduce((sum,side)=>sum+Vector3.Distance(position(nodes.get(side+'UpLeg')!),position(nodes.get(side+'Leg')!))+Vector3.Distance(position(nodes.get(side+'Leg')!),position(nodes.get(side+'Foot')!)),0)/2;
}
function position(node:TransformNode):Vector3{node.computeWorldMatrix(true);return node.getAbsolutePosition().clone();}
function facing(nodes:ReadonlyMap<string,TransformNode>):number {
  const forward=position(nodes.get('LeftToeBase')!).subtract(position(nodes.get('LeftFoot')!)).add(position(nodes.get('RightToeBase')!).subtract(position(nodes.get('RightFoot')!)));
  const lateral=position(nodes.get('LeftUpLeg')!).subtract(position(nodes.get('RightUpLeg')!));
  const up=position(nodes.get('Head')!).subtract(position(nodes.get('Hips')!));
  if(up.y<up.length()*.8||Math.abs(lateral.y)>lateral.length()*.3||Math.hypot(forward.x,forward.z)<forward.length()*.6)throw new Error('人物参考姿态需为Y向上的直立T/A站姿，且双脚朝向可识别。');
  if(lateral.length()<up.length()*.015||Math.abs(Vector3.Dot(forward.normalize(),lateral.normalize()))>.4)throw new Error('人物左右关节或脚部朝向不符合人形结构。');
  return Math.atan2(forward.x,forward.z);
}

function cachedJointMapping(nodes:readonly TransformNode[],identified:Record<string,number>):Record<string,number>|null {
  const declarations=nodes.map(node=>node.metadata?.gltf?.extras?.manualRoamHumanoid??node.metadata?.manualRoamHumanoid).filter(value=>value!==undefined);
  if(!declarations.length)return null;
  if(declarations.length!==1)throw new Error('人物自动适配缓存metadata重复。');
  const cached=declarations[0];
  if(!cached||cached.version!==1||cached.algorithm!=='humanoid-semantic-v1'||cached.motionProfile!=='mixamo-humanoid-v2'||!cached.joints||typeof cached.joints!=='object'||Object.keys(cached.joints).length!==Object.keys(identified).length)throw new Error('人物自动适配缓存metadata版本或结构无效，请重新导入。');
  const byGltfIndex=new Map<number,number>();
  nodes.forEach((node,index)=>{
    const pointers=node._internalMetadata?.gltf?.pointers;
    if(Array.isArray(pointers))for(const pointer of pointers){const match=typeof pointer==='string'?/^\/nodes\/(\d+)$/.exec(pointer):null;if(match){const gltfIndex=Number(match[1]);if(byGltfIndex.has(gltfIndex)&&byGltfIndex.get(gltfIndex)!==index)throw new Error('人物自动适配缓存节点索引重复。');byGltfIndex.set(gltfIndex,index);}}
  });
  const resolved:Record<string,number>={};
  for(const [name,index] of Object.entries(identified)) {
    const gltfIndex=cached.joints[name];
    if(!Number.isInteger(gltfIndex)||gltfIndex<0||byGltfIndex.get(gltfIndex)!==index)throw new Error(`人物自动适配缓存映射已失效：${name}，请重新导入。`);
    resolved[name]=byGltfIndex.get(gltfIndex)!;
  }
  return resolved;
}

export function identifyRuntimeHumanoid(container:AssetContainer):ManualRoamRigBinding {
  const meshes=container.meshes.filter(mesh=>mesh.getTotalVertices()>0),skeletons=new Set(meshes.map(mesh=>mesh.skeleton));
  if(!meshes.length||skeletons.size!==1||skeletons.has(null))throw new Error('自动适配需要所有人物网格绑定同一有效骨架。');
  const skeleton=meshes[0].skeleton!,linked=new Set(skeleton.bones.map(bone=>bone.getTransformNode()).filter(Boolean));
  const all=[...new Set([...container.transformNodes,...container.meshes])];
  const index=new Map(all.map((node,i)=>[node,i]));
  const candidates=all.map((node,i)=>({index:i,name:linked.has(node)?node.name:'',parent:node.parent?index.get(node.parent as TransformNode)??null:null}));
  const identified=identifyManualRoamHumanoid(candidates),cached=cachedJointMapping(all,identified);
  const joints=new Map(Object.entries(cached??identified).map(([name,i])=>[name,all[i] as TransformNode]));
  for(const bone of skeleton.bones) {
    const node=bone.getTransformNode();
    if(!node)throw new Error(`人物骨骼缺少关联节点：${bone.name}`);
    const q=node.rotationQuaternion??Quaternion.FromEulerVector(node.rotation);
    if(![...node.position.asArray(),...node.scaling.asArray(),...q.asArray()].every(Number.isFinite)||Math.min(...node.scaling.asArray())<=0||Math.abs(node.scaling.x-node.scaling.y)>1e-4||Math.abs(node.scaling.x-node.scaling.z)>1e-4||Math.abs(q.length()-1)>.01)throw new Error(`人物骨骼变换无效或包含非均匀缩放：${node.name}`);
    if(!Array.from(bone.getAbsoluteInverseBindMatrix().m).every(Number.isFinite)||Math.abs(bone.getRestMatrix().determinant())<1e-12)throw new Error(`人物蒙皮绑定矩阵无效：${node.name}`);
  }
  for(const mesh of meshes) {
    const count=mesh.getTotalVertices(),weights=mesh.getVerticesData(VertexBuffer.MatricesWeightsKind),indices=mesh.getVerticesData(VertexBuffer.MatricesIndicesKind);
    const extraWeights=mesh.getVerticesData(VertexBuffer.MatricesWeightsExtraKind),extraIndices=mesh.getVerticesData(VertexBuffer.MatricesIndicesExtraKind);
    const extended=mesh.numBoneInfluencers>4||Boolean(extraWeights)||Boolean(extraIndices);
    if(!weights||!indices||weights.length!==count*4||indices.length!==count*4||mesh.numBoneInfluencers>8||extended&&(!extraWeights||!extraIndices||extraWeights.length!==count*4||extraIndices.length!==count*4))throw new Error(`人物蒙皮权重格式无效：${mesh.name}，当前最多支持8个骨骼影响。`);
    for(let v=0;v<count;v++){
      let sum=0;
      for(let k=0;k<(extended?8:4);k++){
        const i=v*4+k%4,w=(k<4?weights:extraWeights!)[i],joint=(k<4?indices:extraIndices!)[i];
        if(!Number.isFinite(w)||w<0||!Number.isInteger(joint)||joint<0||joint>=skeleton.bones.length)throw new Error(`人物蒙皮权重或索引无效：${mesh.name}`);
        sum+=w;
      }
      if(Math.abs(sum-1)>.01)throw new Error(`人物蒙皮权重未归一化：${mesh.name}`);
    }
  }
  const length=humanoidLegLength(joints);
  if(!Number.isFinite(length)||length<1e-6)throw new Error('人物腿部长度无效。');
  for(const [name,child] of Object.entries(endpoint))if(Vector3.Distance(position(joints.get(name)!),position(joints.get(child)!))<length*.002)throw new Error(`人物关节间距无效：${name}`);
  facing(joints);
  const footReferenceUp=new Map(['LeftFoot','RightFoot'].map(name=>[name,Vector3.TransformNormal(Vector3.Up(),Matrix.Invert(joints.get(name)!.computeWorldMatrix(true))).normalize()]));
  return {joints,automatic:true,facingYaw:0,warnings:[],legLength:length,metadataSource:cached?'embedded':'detected',footReferenceUp};
}

function rotateInWorld(node:TransformNode,rotation:Quaternion):void {
  const world=node.computeWorldMatrix(true),delta=Matrix.Compose(Vector3.One(),rotation,Vector3.Zero());
  const rotated=world.multiply(delta);
  // 平移不参与参考旋转，局部位置、比例继续由原人物拥有。
  const parentInverse=node.parent?Matrix.Invert((node.parent as TransformNode).computeWorldMatrix(true)):Matrix.Identity();
  const q=Quaternion.Identity();rotated.multiply(parentInverse).decompose(undefined,q);
  node.rotationQuaternion=q.normalize();node.rotation.setAll(0);node.computeWorldMatrix(true);
}

function collectFingerChains(hand:TransformNode,linked:ReadonlySet<TransformNode>):TransformNode[][] {
  const roots=hand.getChildren().filter((child):child is TransformNode=>linked.has(child as TransformNode)&&Vector3.Distance(position(child as TransformNode),position(hand))>1e-4);
  return roots.map(root=>{
    const chain:TransformNode[]=[root];
    let current=root;
    while(chain.length<5){
      const children=current.getChildren().filter((child):child is TransformNode=>linked.has(child as TransformNode)&&Vector3.Distance(position(child as TransformNode),position(current))>1e-4);
      if(children.length!==1)break;
      chain.push(children[0]);current=children[0];
    }
    return chain;
  });
}

function calibrateHandAndFingers(foreArm:TransformNode,hand:TransformNode,desiredForeDir:Vector3,targetForward:Vector3,linked:ReadonlySet<TransformNode>):void {
  const chains=collectFingerChains(hand,linked);
  if(chains.length<2)return;
  let thumbIndex=chains.findIndex(chain=>/thumb/i.test(chain[0].name));
  if(thumbIndex<0&&chains.length>=3){
    const handPos=position(hand);
    let nearest=0,minDist=Infinity;
    chains.forEach((chain,index)=>{const dist=Vector3.Distance(position(chain[0]),handPos);if(dist<minDist){minDist=dist;nearest=index;}});
    thumbIndex=nearest;
  }
  const thumbChain=thumbIndex>=0?chains[thumbIndex]:null;
  const mcpChains=chains.filter((_,index)=>index!==thumbIndex);
  if(mcpChains.length<2)return;
  const middleChain=mcpChains.find(chain=>/middle/i.test(chain[0].name));
  const palmTarget=middleChain?position(middleChain[0]):mcpChains.reduce((sum,chain)=>sum.add(position(chain[0])),Vector3.Zero()).scale(1/mcpChains.length);
  const handDir=palmTarget.subtract(position(hand));
  if(handDir.lengthSquared()>1e-8){
    handDir.normalize();
    if(Vector3.Dot(handDir,desiredForeDir)>0.15)rotateInWorld(hand,Quaternion.FromUnitVectorsToRef(handDir,desiredForeDir,new Quaternion()));
  }
  let indexChain=mcpChains.find(chain=>/index/i.test(chain[0].name));
  let pinkyChain=mcpChains.find(chain=>/pinky|little/i.test(chain[0].name));
  if((!indexChain||!pinkyChain)&&thumbChain){
    const thumbPos=position(thumbChain[0]);
    const sorted=[...mcpChains].sort((a,b)=>Vector3.Distance(position(a[0]),thumbPos)-Vector3.Distance(position(b[0]),thumbPos));
    indexChain??=sorted[0];pinkyChain??=sorted.at(-1);
  }
  if(indexChain&&pinkyChain&&indexChain!==pinkyChain){
    const radialRaw=position(indexChain[0]).subtract(position(pinkyChain[0]));
    const radialActual=radialRaw.subtract(desiredForeDir.scale(Vector3.Dot(radialRaw,desiredForeDir)));
    const radialDesired=targetForward.subtract(desiredForeDir.scale(Vector3.Dot(targetForward,desiredForeDir)));
    if(radialActual.lengthSquared()>1e-8&&radialDesired.lengthSquared()>1e-8){
      radialActual.normalize();radialDesired.normalize();
      if(Vector3.Dot(radialActual,radialDesired)>-0.85){
        const fullTwist=Quaternion.FromUnitVectorsToRef(radialActual,radialDesired,new Quaternion());
        // 前臂与手腕协同分担旋前角，使参考T姿态掌心自然朝下且前臂蒙皮不拧麻花。
        rotateInWorld(foreArm,Quaternion.Slerp(Quaternion.Identity(),fullTwist,0.65));
        rotateInWorld(hand,Quaternion.Slerp(Quaternion.Identity(),fullTwist,0.35));
      }
    }
  }
  // 共享动作包不含手指轨道；将建模大张的未驱动手指收拢为自然放松微曲姿态。
  const orderedFingers=[...mcpChains].sort((a,b)=>Vector3.Dot(position(b[0]),targetForward)-Vector3.Dot(position(a[0]),targetForward));
  orderedFingers.forEach((chain,index)=>{
    const ratio=orderedFingers.length>1?index/(orderedFingers.length-1):0.5;
    if(chain.length>=2){
      const seg=position(chain[1]).subtract(position(chain[0])).normalize();
      const segHoriz=new Vector3(seg.x,0,seg.z),axisHoriz=new Vector3(desiredForeDir.x,0,desiredForeDir.z);
      if(segHoriz.lengthSquared()>1e-6&&axisHoriz.lengthSquared()>1e-6){
        segHoriz.normalize();axisHoriz.normalize();
        const adduction=Quaternion.FromUnitVectorsToRef(segHoriz,axisHoriz,new Quaternion());
        rotateInWorld(chain[0],Quaternion.Slerp(Quaternion.Identity(),adduction,0.88));
      }
    }
    const targets=[(26+ratio*12)*Math.PI/180,(42+ratio*14)*Math.PI/180,(22+ratio*10)*Math.PI/180];
    for(let k=0;k<Math.min(3,chain.length-1);k++){
      const seg=position(chain[k+1]).subtract(position(chain[k])).normalize();
      const refDir=k===0?desiredForeDir:position(chain[k]).subtract(position(chain[k-1])).normalize();
      const existing=seg.y<refDir.y?Math.acos(Math.max(-1,Math.min(1,Vector3.Dot(refDir,seg)))):0;
      const addAngle=Math.max(0,targets[k]-existing);
      const psi=Math.acos(Math.max(-1,Math.min(1,Vector3.Dot(seg,Vector3.Down()))));
      if(addAngle>1e-3&&psi>0.05){
        const toDown=Quaternion.FromUnitVectorsToRef(seg,Vector3.Down(),new Quaternion());
        rotateInWorld(chain[k],Quaternion.Slerp(Quaternion.Identity(),toDown,Math.min(0.92,addAngle/psi)));
      }
    }
  });
  if(thumbChain&&thumbChain.length>=2){
    const seg0=position(thumbChain[1]).subtract(position(thumbChain[0])).normalize();
    const thumbRelaxDir=desiredForeDir.scale(0.68).add(targetForward.scale(0.32)).add(Vector3.Down().scale(0.66)).normalize();
    if(Vector3.Dot(seg0,thumbRelaxDir)<0.98){
      const relax=Quaternion.FromUnitVectorsToRef(seg0,thumbRelaxDir,new Quaternion());
      rotateInWorld(thumbChain[0],Quaternion.Slerp(Quaternion.Identity(),relax,0.68));
    }
    const inward=Vector3.Down().scale(0.68).subtract(targetForward.scale(0.73)).normalize();
    for(let k=1;k<Math.min(3,thumbChain.length-1);k++){
      const seg=position(thumbChain[k+1]).subtract(position(thumbChain[k])).normalize();
      const psi=Math.acos(Math.max(-1,Math.min(1,Vector3.Dot(seg,inward))));
      if(psi>0.08){
        const toInward=Quaternion.FromUnitVectorsToRef(seg,inward,new Quaternion());
        rotateInWorld(thumbChain[k],Quaternion.Slerp(Quaternion.Identity(),toInward,Math.min(0.65,(20*Math.PI/180)/psi)));
      }
    }
  }
}

/** 校准动画参考姿态只改变骨骼rest，真实inverse bind和网格权重保持原样。 */
export function prepareHumanoidReference(container:AssetContainer,binding:ManualRoamRigBinding,source:ReadonlyMap<string,TransformNode>):ManualRoamRigBinding {
  const targetYaw=facing(binding.joints),sourceYaw=facing(source),yaw=targetYaw-sourceYaw;
  const assetParent=container.rootNodes[0]?.parent as TransformNode|null;
  const targetForward=new Vector3(Math.sin(targetYaw),0,Math.cos(targetYaw));
  const assetForward=assetParent?Vector3.TransformNormal(targetForward,Matrix.Invert(assetParent.computeWorldMatrix(true))):targetForward;
  // 出生点/漫游朝向由外层节点拥有，不能在自动朝向补偿中抵消它。
  const assetYaw=Math.atan2(assetForward.x,assetForward.z);
  const alignment=Matrix.RotationY(yaw);
  const linked=new Set(container.skeletons.flatMap(skeleton=>skeleton.bones.map(bone=>bone.getTransformNode()).filter((node):node is TransformNode=>Boolean(node))));
  // 躯干、头颈、锁骨和腿部保持原始站立姿态，避免把生理曲率与自然站距误矫正为仰头、挺胸、撅臀或并腿；校准上肢、手掌与鞋底参考。
  for(const side of ['Left','Right'] as const){
    const arm=binding.joints.get(side+'Arm')!,foreArm=binding.joints.get(side+'ForeArm')!,hand=binding.joints.get(side+'Hand')!;
    const origArmDir=position(foreArm).subtract(position(arm)).normalize();
    const origForeDir=position(hand).subtract(position(foreArm)).normalize();
    const hadElbowBend=Vector3.Cross(origArmDir,origForeDir).length()>0.14;
    const desiredArmDir=Vector3.TransformNormal(position(source.get(side+'ForeArm')!).subtract(position(source.get(side+'Arm')!)),alignment).normalize();
    rotateInWorld(arm,Quaternion.FromUnitVectorsToRef(origArmDir,desiredArmDir,new Quaternion()));
    if(hadElbowBend){
      const curForeDir=position(hand).subtract(position(foreArm)).normalize();
      const curHinge=Vector3.Cross(desiredArmDir,curForeDir),desiredHinge=Vector3.Cross(desiredArmDir,targetForward);
      if(curHinge.lengthSquared()>1e-4&&desiredHinge.lengthSquared()>1e-4){
        rotateInWorld(arm,Quaternion.FromUnitVectorsToRef(curHinge.normalize(),desiredHinge.normalize(),new Quaternion()));
      }
    }
    const curForeDir=position(hand).subtract(position(foreArm)).normalize();
    const desiredForeDir=Vector3.TransformNormal(position(source.get(side+'Hand')!).subtract(position(source.get(side+'ForeArm')!)),alignment).normalize();
    rotateInWorld(foreArm,Quaternion.FromUnitVectorsToRef(curForeDir,desiredForeDir,new Quaternion()));
    calibrateHandAndFingers(foreArm,hand,desiredForeDir,targetForward,linked);

    const footName=side+'Foot',foot=binding.joints.get(footName)!;
    const footUp=binding.footReferenceUp?.get(footName);
    // 脚踝到脚趾常常斜向下，不代表鞋底法线；直立参考只恢复原鞋底水平，不能套用源人物的脚骨轴。
    const actualFoot=footUp?Vector3.TransformNormal(footUp,foot.computeWorldMatrix(true)).normalize():position(binding.joints.get(side+'ToeBase')!).subtract(position(foot)).normalize();
    const desiredFoot=footUp?Vector3.Up():Vector3.TransformNormal(position(source.get(side+'ToeBase')!).subtract(position(source.get(footName)!)),alignment).normalize();
    rotateInWorld(foot,Quaternion.FromUnitVectorsToRef(actualFoot,desiredFoot,new Quaternion()));
  }
  for(const skeleton of container.skeletons)for(const bone of skeleton.bones){const node=bone.getTransformNode()!;bone.setRestMatrix(Matrix.Compose(node.scaling,node.rotationQuaternion??Quaternion.FromEulerVector(node.rotation),node.position));}
  return {...binding,facingYaw:sourceYaw-assetYaw,referenceYaw:yaw};
}

type Pose={position:Vector3;scaling:Vector3;rotation:Quaternion};
function pose(node:TransformNode):Pose{return{position:node.position.clone(),scaling:node.scaling.clone(),rotation:node.rotationQuaternion?.clone()??Quaternion.FromEulerVector(node.rotation)};}
function matrix(value:Pose):Matrix{return Matrix.Compose(value.scaling,value.rotation,value.position);}

/** 源动作的Idle承载默认下肢站姿与鞋型静态补偿；相对这套中立姿态传递骨盆与下肢运动，避免把源站姿偏角传给新人物。 */
export function sampleHumanoidFootReference(source:ReadonlyMap<string,TransformNode>,idle:AnimationGroup):ReadonlyMap<string,Matrix> {
  const tracks=new Map(idle.targetedAnimations.map(track=>[`${track.target.name}:${track.animation.targetProperty}`,track.animation]));
  const worlds=new Map<string,Matrix>();
  for(const [name,node] of source){
    const rotation=tracks.get(`${name}:rotationQuaternion`)?.evaluate(idle.from);
    if(!rotation)throw new Error(`Idle中立姿态缺少旋转轨道：${name}`);
    const translation=name==='Hips'?tracks.get(`${name}:position`)?.evaluate(idle.from):node.position;
    if(!translation)throw new Error('Idle中立姿态缺少骨盆位置轨道。');
    const parent=MANUAL_ROAM_HUMANOID_PARENTS[name];
    worlds.set(name,Matrix.Compose(node.scaling,rotation,translation).multiply(parent?worlds.get(parent)!:node.parent?.getWorldMatrix()??Matrix.IdentityReadOnly));
  }
  return new Map([...worlds].filter(([name])=>name==='Hips'||name.endsWith('UpLeg')||name.endsWith('Leg')||name.endsWith('Foot')||name.endsWith('ToeBase')));
}

function buildLocomotionTargetReference(
  target:ReadonlyMap<string,TransformNode>,
  targetWorld:ReadonlyMap<string,Matrix>,
  source:ReadonlyMap<string,TransformNode>,
  clipName:string,
  yaw:number,
  highHipPivot:boolean,
):Map<string,Matrix> {
  const adjusted=new Map(targetWorld);
  const forward=new Vector3(Math.sin(yaw),0,Math.cos(yaw));
  const right=Vector3.Cross(Vector3.Up(),forward).normalize();
  const forwardGait=/^(Walk|Run)(Forward|Backward)$/.test(clipName);
  const runGait=/^Run/.test(clipName);
  const rotateMatrix=(base:Matrix,delta:Quaternion)=>base.multiply(Matrix.Compose(Vector3.One(),delta,Vector3.Zero()));
  const pitchRot=(deg:number)=>{
    const rad=deg*Math.PI/180;
    return Quaternion.FromUnitVectorsToRef(Vector3.Up(),Vector3.Up().scale(Math.cos(rad)).add(forward.scale(Math.sin(rad))),new Quaternion());
  };
  const tgtHipsPos=position(target.get('Hips')!);

  // 消除目标站姿小腿初始微屈膝偏角；高髋枢轴模型（骨盆与髋关节近等高）基于Idle矢状零点同步微调大小腿横向平行度与跑步后展角，防止高抬腿掀开分体衣摆并消除支撑蹲姿。
  for(const side of ['Left','Right'] as const){
    const upLegName=side+'UpLeg',legName=side+'Leg',footName=side+'Foot';
    const hipPos=position(target.get(upLegName)!),kneePos=position(target.get(legName)!),footPos=position(target.get(footName)!);
    const thighDir=kneePos.subtract(hipPos).normalize(),shinDir=footPos.subtract(kneePos).normalize();
    const qStraight=Vector3.Dot(thighDir,shinDir)<1-1e-6
      ? Quaternion.FromUnitVectorsToRef(shinDir,thighDir,new Quaternion())
      : Quaternion.Identity();
    if(highHipPivot){
      const outSign=Math.sign(Vector3.Dot(hipPos.subtract(tgtHipsPos),right))||(side==='Left'?-1:1);
      const unpinchRad=1.2*Math.PI/180;
      const qOut=Quaternion.FromUnitVectorsToRef(
        Vector3.Down(),
        Vector3.Down().scale(Math.cos(unpinchRad)).add(right.scale(outSign*Math.sin(unpinchRad))),
        new Quaternion(),
      );
      const qBack=forwardGait&&runGait?pitchRot(4.2):Quaternion.Identity();
      const legDelta=qOut.multiply(qBack);
      adjusted.set(upLegName,rotateMatrix(targetWorld.get(upLegName)!,legDelta));
      adjusted.set(legName,rotateMatrix(targetWorld.get(legName)!,qStraight.multiply(legDelta)));
    }else if(Vector3.Dot(thighDir,shinDir)<1-1e-6){
      adjusted.set(legName,rotateMatrix(targetWorld.get(legName)!,qStraight));
    }
  }

  // 宽肩写实人物在前后步态适度内收上臂消除侧向架肘；跑步增加轻微前臂屈肘预紧避免后摆松垮垂臂与前摆平端。
  if(forwardGait){
    const srcShoulderSpan=Vector3.Distance(position(source.get('LeftArm')!),position(source.get('RightArm')!));
    const srcTorso=Math.max(0.1,position(source.get('Neck')!).y-position(source.get('Hips')!).y);
    const tgtShoulderSpan=Vector3.Distance(position(target.get('LeftArm')!),position(target.get('RightArm')!));
    const tgtTorso=Math.max(0.1,position(target.get('Neck')!).y-position(target.get('Hips')!).y);
    const wideRatio=Math.max(0,(tgtShoulderSpan/tgtTorso)/(srcShoulderSpan/srcTorso)-0.92);
    const armTuck=Math.min(5.5,2.2+wideRatio*16)*Math.PI/180;
    const elbowTighten=runGait?8*Math.PI/180:0;
    for(const side of ['Left','Right'] as const){
      const sign=side==='Left'?-1:1;
      const armOut=right.scale(sign);
      const preTuck=armOut.scale(Math.cos(armTuck)).add(Vector3.Down().scale(Math.sin(armTuck)));
      const armTuckDelta=Quaternion.FromUnitVectorsToRef(armOut,preTuck,new Quaternion());
      adjusted.set(side+'Arm',rotateMatrix(targetWorld.get(side+'Arm')!,armTuckDelta));
      if(elbowTighten>0){
        const flexedDir=armOut.scale(Math.cos(elbowTighten)).add(forward.scale(Math.sin(elbowTighten)));
        const elbowDelta=Quaternion.FromUnitVectorsToRef(armOut,flexedDir,new Quaternion());
        adjusted.set(side+'ForeArm',rotateMatrix(targetWorld.get(side+'ForeArm')!,elbowDelta));
      }
    }
  }

  // 异构脊柱（下腰短、胸段长）跑步时：骨盆与腰胸同向平顺微前倾，既使前衣摆严密贴合裤腰零裂口，又消除下腰反弓凹陷与上胸僵直。
  if(runGait){
    const srcHipsY=position(source.get('Hips')!).y,srcNeckY=position(source.get('Neck')!).y,srcSp2Y=position(source.get('Spine2')!).y;
    const tgtNeckY=position(target.get('Neck')!).y,tgtSp2Y=position(target.get('Spine2')!).y;
    const srcLowerShare=(srcSp2Y-srcHipsY)/Math.max(0.1,srcNeckY-srcHipsY);
    const tgtLowerShare=(tgtSp2Y-tgtHipsPos.y)/Math.max(0.1,tgtNeckY-tgtHipsPos.y);
    const imbalance=Math.max(0,Math.min(0.45,srcLowerShare-tgtLowerShare));
    if(imbalance>0.05){
      const scale=imbalance/0.35;
      adjusted.set('Hips',rotateMatrix(targetWorld.get('Hips')!,pitchRot(3.8*scale)));
      adjusted.set('Spine',rotateMatrix(targetWorld.get('Spine')!,pitchRot(3.4*scale)));
      adjusted.set('Spine1',rotateMatrix(targetWorld.get('Spine1')!,pitchRot(3.4*scale)));
      adjusted.set('Spine2',rotateMatrix(targetWorld.get('Spine2')!,pitchRot(4.4*scale)));
      adjusted.set('Neck',rotateMatrix(targetWorld.get('Neck')!,pitchRot(-3.0*scale)));
      adjusted.set('Head',rotateMatrix(targetWorld.get('Head')!,pitchRot(-1.5*scale)));
    }
  }
  return adjusted;
}

/** 在加载时烘焙世界姿态，再按目标真实父链求局部旋转；额外辅助骨不要求伪造源层级。 */
export function retargetHumanoidGroup(original:AnimationGroup,source:ReadonlyMap<string,TransformNode>,binding:ManualRoamRigBinding,name:string,footReference?:ReadonlyMap<string,Matrix>):AnimationGroup {
  const scene=original.getScene(),target=binding.joints;
  const sourcePose=new Map([...source].map(([semantic,node])=>[semantic,pose(node)]));
  const sourceWorld=new Map([...source].map(([semantic,node])=>[semantic,node.computeWorldMatrix(true).clone()]));
  const targetWorld=new Map([...target].map(([semantic,node])=>[semantic,node.computeWorldMatrix(true).clone()]));
  const targetYaw=facing(target);
  const alignment=Matrix.RotationY(binding.referenceYaw??-binding.facingYaw);
  const locomotionPose=original.name!=='Idle'&&!original.name.startsWith('Turn');
  const isRunClip=/^Run/.test(original.name);
  const hipJointOffset=position(target.get('Hips')!).y-(position(target.get('LeftUpLeg')!).y+position(target.get('RightUpLeg')!).y)/2;
  const highHipPivot=hipJointOffset<binding.legLength*0.04;
  // 高髋枢轴骨骼在跑步时对大小腿世界摆角同步温和收敛，保持大小腿伸展与触地闭环不变，避免腰线高枢轴大幅摆腿撕开分体衣裤或掏空臀沟。
  const legSwingScale=isRunClip&&highHipPivot?0.84:1;
  const effectiveTargetWorld=locomotionPose?buildLocomotionTargetReference(target,targetWorld,source,original.name,targetYaw,highHipPivot):targetWorld;
  const resolveSourceRef=(semantic:string):Matrix=>{
    if(locomotionPose&&!highHipPivot&&(semantic.endsWith('UpLeg')||semantic.endsWith('Leg')))return sourceWorld.get(semantic)!;
    return footReference?.get(semantic)??sourceWorld.get(semantic)!;
  };
  const sourceAlignedInv=new Map([...target].map(([semantic])=>[semantic,Matrix.Invert(resolveSourceRef(semantic).multiply(alignment))]));
  const corrections=new Map([...target].map(([semantic])=>[semantic,effectiveTargetWorld.get(semantic)!.multiply(sourceAlignedInv.get(semantic)!)]));
  const sourceHipsReference=(footReference?.get('Hips')??sourceWorld.get('Hips')!).getTranslation();
  const byNode=new Map([...source].map(([semantic,node])=>[node,semantic]));
  const rotations=new Map(original.targetedAnimations.filter(track=>track.animation.targetProperty==='rotationQuaternion').map(track=>[byNode.get(track.target)!,track.animation]));
  const sourceHips=source.get('Hips')!,targetHips=target.get('Hips')!,hipsBase=targetHips.position.clone();
  const hipsAnimation=original.targetedAnimations.find(track=>track.target===sourceHips&&track.animation.targetProperty==='position')?.animation;
  const fps=original.targetedAnimations[0].animation.framePerSecond;
  if(!hipsAnimation||rotations.size!==target.size)throw new Error(`动作轨道无法完整绑定：${original.name}`);
  const targetNodes=new Set<TransformNode>();
  for(const node of target.values()){let current:TransformNode|null=node;while(current){targetNodes.add(current);current=current.parent as TransformNode|null;}}
  const poses=new Map([...targetNodes].map(node=>[node,pose(node)]));
  const semanticByTarget=new Map([...target].map(([semantic,node])=>[node,semantic]));
  const keys=new Map([...target].map(([semantic])=>[semantic,[] as {frame:number;value:Quaternion}[]]));
  const hipKeys:{frame:number;value:Vector3}[]=[];
  const frames=new Set<number>([original.from,original.to]);
  for(let f=original.from;f<original.to;f+=1)frames.add(f);
  for(const track of original.targetedAnimations)for(const key of track.animation.getKeys())frames.add(key.frame);
  if(frames.size>10000)throw new Error('动作采样数量超出自动适配上限。');
  const legRatio=binding.legLength/humanoidLegLength(source);
  // 所有前置校验完成后才登记到Scene，拒绝无效片段时不能遗留空动作组。
  const group=new AnimationGroup(name,scene);
  try {
    for(const frame of [...frames].sort((a,b)=>a-b)) {
      const animatedSource=new Map<string,Matrix>();
      for(const [semantic,node] of source) {
        const rest=sourcePose.get(semantic)!,local=Matrix.Compose(rest.scaling,rotations.get(semantic)!.evaluate(frame),semantic==='Hips'?hipsAnimation.evaluate(frame):rest.position);
        const parent=MANUAL_ROAM_HUMANOID_PARENTS[semantic];
        animatedSource.set(semantic,local.multiply(parent?animatedSource.get(parent)!:node.parent?.getWorldMatrix()??Matrix.IdentityReadOnly));
      }
      const animatedTarget=new Map<TransformNode,Matrix>();
      const resolve=(node:TransformNode):Matrix=>{
        const existing=animatedTarget.get(node);if(existing)return existing;
        const parent=node.parent as TransformNode|null,parentWorld=parent?resolve(parent):Matrix.IdentityReadOnly,rest=poses.get(node)!;
        const semantic=semanticByTarget.get(node);
        if(!semantic){const world=matrix(rest).multiply(parentWorld);animatedTarget.set(node,world);return world;}
        let desired:Matrix;
        if(legSwingScale<0.999&&(semantic.endsWith('UpLeg')||semantic.endsWith('Leg'))){
          const worldDeltaMat=sourceAlignedInv.get(semantic)!.multiply(animatedSource.get(semantic)!).multiply(alignment);
          const deltaQuat=Quaternion.Identity();
          worldDeltaMat.decompose(undefined,deltaQuat);deltaQuat.normalize();
          if(deltaQuat.w<0)deltaQuat.scaleInPlace(-1);
          const scaledDelta=Quaternion.Slerp(Quaternion.Identity(),deltaQuat,legSwingScale).normalize();
          desired=effectiveTargetWorld.get(semantic)!.multiply(Matrix.Compose(Vector3.One(),scaledDelta,Vector3.Zero()));
        }else{
          desired=corrections.get(semantic)!.multiply(animatedSource.get(semantic)!).multiply(alignment);
        }
        const rotation=Quaternion.Identity();desired.multiply(Matrix.Invert(parentWorld)).decompose(undefined,rotation);rotation.normalize();
        if(!rotation.asArray().every(Number.isFinite))throw new Error(`动作重定向产生无效旋转：${semantic}`);
        const previous=keys.get(semantic)!.at(-1)?.value;if(previous&&Quaternion.Dot(previous,rotation)<0)rotation.scaleInPlace(-1);
        keys.get(semantic)!.push({frame,value:rotation});
        let translation=rest.position;
        if(semantic==='Hips'){
          const rawDelta=animatedSource.get('Hips')!.getTranslation().subtract(sourceHipsReference);
          // 长腿异构人物在跑步中适度收敛向下静态压低量以舒展支撑腿消除半蹲，同时保证支撑期足部IK全程可达锁地。
          const yScale=locomotionPose?(rawDelta.y<0?(isRunClip?Math.min(legRatio,0.42):Math.min(legRatio,1+(legRatio-1)*0.35)):(isRunClip?Math.min(legRatio,0.85):legRatio)):legRatio;
          const worldDelta=Vector3.TransformNormal(new Vector3(rawDelta.x*legRatio,rawDelta.y*yScale,0),alignment);
          translation=hipsBase.add(Vector3.TransformNormal(worldDelta,Matrix.Invert(parentWorld)));hipKeys.push({frame,value:translation});
        }
        const world=Matrix.Compose(rest.scaling,rotation,translation).multiply(parentWorld);animatedTarget.set(node,world);return world;
      };
      for(const node of target.values())resolve(node);
    }
    for(const [semantic,node] of target){const animation=new Animation(`${name}-${semantic}`,'rotationQuaternion',fps,Animation.ANIMATIONTYPE_QUATERNION);animation.setKeys(keys.get(semantic)!);group.addTargetedAnimation(animation,node);}
    const animation=new Animation(`${name}-hips-height`,'position',fps,Animation.ANIMATIONTYPE_VECTOR3);animation.setKeys(hipKeys);group.addTargetedAnimation(animation,targetHips);
    group.normalize(original.from,original.to);group.stop();return group;
  }catch(error){group.dispose();throw error;}
}

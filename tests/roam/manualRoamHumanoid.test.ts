import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { AssetContainer, Bone, LoadAssetContainerAsync, Matrix, Mesh, NullEngine, Quaternion, Scene, Skeleton, TransformNode, Vector3, VertexBuffer } from '@babylonjs/core';
import { analyzeManualRoamHumanoid } from '../../electron/shared/manualRoamHumanoid.ts';
import { ManualRoamAvatarAnimator } from '../../src/runtime/roam/ManualRoamAvatarAnimator.ts';
import { ManualRoamFootIK } from '../../src/runtime/roam/ManualRoamFootIK.ts';
import { measureManualRoamSole } from '../../src/runtime/roam/manualRoamSoleGeometry.ts';
import { identifyRuntimeHumanoid, prepareHumanoidReference, retargetHumanoidGroup } from '../../src/runtime/roam/manualRoamHumanoid.ts';
import { validateManualRoamRigNodes } from '../../src/runtime/roam/manualRoamAvatarRig.ts';
import '@babylonjs/loaders/glTF/index.js';

async function jsonFile(path: string) { const file = await readFile(path); return JSON.parse(file.toString('utf8',20,20+file.readUInt32LE(12))); }
const ordinary = 'scripts/manual-roam-assets/sources/Xbot.glb';
const loadInScene=async(scene:Scene,path=ordinary)=>LoadAssetContainerAsync(new Uint8Array(await readFile(path)),scene,{pluginExtension:'.glb',pluginOptions:{gltf:{animationStartMode:0,skipMaterials:true}}});

test('普通Mixamo人物无需专用metadata即可识别全部语义关节且不改变源JSON', async () => {
  const json = await jsonFile(ordinary), before = JSON.stringify(json);
  const result = analyzeManualRoamHumanoid(json);
  assert.equal(result.metadata.version,1);
  assert.equal(Object.keys(result.metadata.joints).length,22);
  assert.match(json.nodes[result.metadata.joints.Hips].name,/Hips/);
  assert.equal(JSON.stringify(json),before);
});

test('导入结构校验拒绝无skin、多skin、非法joint索引、父级冲突和骨架循环',async()=>{
  const source=await jsonFile(ordinary),known=analyzeManualRoamHumanoid(source).metadata.joints;
  assert.throws(()=>analyzeManualRoamHumanoid(null),/结构/);
  assert.throws(()=>analyzeManualRoamHumanoid({}),/节点/);
  const noSkin=structuredClone(source);for(const node of noSkin.nodes)delete node.skin;
  assert.throws(()=>analyzeManualRoamHumanoid(noSkin),/骨架/);
  const multiple=structuredClone(source);multiple.skins.push(structuredClone(multiple.skins[0]));multiple.nodes.filter((node:{mesh?:number})=>node.mesh!==undefined)[0].skin=1;
  assert.throws(()=>analyzeManualRoamHumanoid(multiple),/同一/);
  const wrongIndex=structuredClone(source);wrongIndex.skins[0].joints[0]=wrongIndex.nodes.length;
  assert.throws(()=>analyzeManualRoamHumanoid(wrongIndex),/关节/);
  const duplicateParent=structuredClone(source);duplicateParent.nodes[known.Hips].children.push(known.LeftHand);
  assert.throws(()=>analyzeManualRoamHumanoid(duplicateParent),/父级/);
  const wrongParent=structuredClone(source);wrongParent.nodes[known.LeftForeArm].children=wrongParent.nodes[known.LeftForeArm].children.filter((index:number)=>index!==known.LeftHand);wrongParent.nodes[known.Hips].children.push(known.LeftHand);
  assert.throws(()=>analyzeManualRoamHumanoid(wrongParent),/LeftHand/);
  const cycle=structuredClone(source),root=analyzeManualRoamHumanoid(cycle).rootNodeIndex;
  cycle.nodes[root].children.push(root);
  assert.throws(()=>analyzeManualRoamHumanoid(cycle),/循环/);
});

test('运行时拒绝未蒙皮与多骨架人物、缺失语义及非法参考变换',async()=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  try{
    const avatar=await loadInScene(scene),binding=identifyRuntimeHumanoid(avatar),mesh=avatar.meshes.find(mesh=>mesh.skeleton&&mesh.getTotalVertices()>0)!,skeleton=mesh.skeleton!;
    for(const side of ['Left','Right']){
      const foot=binding.joints.get(side+'Foot')!;foot.computeWorldMatrix(true);
      const expected=Vector3.TransformNormal(Vector3.Up(),Matrix.Invert(foot.getWorldMatrix())).normalize();
      assert.ok(Vector3.Distance(binding.footReferenceUp!.get(side+'Foot')!,expected)<1e-6,'脚底参考上方须来自校准前实际节点姿态');
    }
    mesh.skeleton=null;assert.throws(()=>identifyRuntimeHumanoid(avatar),/骨架/);mesh.skeleton=skeleton;
    const another=new Skeleton('another','another',scene);mesh.skeleton=another;assert.throws(()=>identifyRuntimeHumanoid(avatar),/同一/);mesh.skeleton=skeleton;another.dispose();
    const hand=binding.joints.get('LeftHand')!,name=hand.name;hand.name='unrecognized';assert.throws(()=>identifyRuntimeHumanoid(avatar),/LeftHand/);hand.name=name;
    const bone=skeleton.bones.find(bone=>bone.getTransformNode()===hand)!,rest=bone.getRestMatrix().clone();
    hand.scaling.set(1,2,1);assert.throws(()=>identifyRuntimeHumanoid(avatar),/缩放/);hand.scaling.setAll(1);
    const rotation=hand.rotationQuaternion!.clone();hand.rotationQuaternion!.set(Number.NaN,0,0,1);assert.throws(()=>identifyRuntimeHumanoid(avatar),/变换/);hand.rotationQuaternion=rotation;
    bone.setRestMatrix(Matrix.Zero());assert.throws(()=>identifyRuntimeHumanoid(avatar),/绑定矩阵/);bone.setRestMatrix(rest);
    const head=binding.joints.get('Head')!,headPosition=head.position.clone();head.position.y-=1000;assert.throws(()=>identifyRuntimeHumanoid(avatar),/参考姿态/);head.position.copyFrom(headPosition);
    const parent=hand.parent;hand.parent=binding.joints.get('Hips')!;assert.throws(()=>identifyRuntimeHumanoid(avatar),/父级/);hand.parent=parent;
    assert.equal(identifyRuntimeHumanoid(avatar).joints.size,22);
    avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('非法蒙皮权重不会被裁剪或归一化掩盖，损坏缓存版本明确拒绝',async()=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  try{
    const avatar=await loadInScene(scene),mesh=avatar.meshes.find(mesh=>mesh.skeleton&&mesh.getTotalVertices()>0)!;
    const weights=mesh.getVerticesData(VertexBuffer.MatricesWeightsKind)!.slice(),indices=mesh.getVerticesData(VertexBuffer.MatricesIndicesKind)!.slice();
    for(const bad of [-.2,Number.NaN,0]){
      const changed=weights.slice();changed[0]=bad;mesh.setVerticesData(VertexBuffer.MatricesWeightsKind,changed);
      assert.throws(()=>identifyRuntimeHumanoid(avatar),/权重/);assert.deepEqual(mesh.getVerticesData(VertexBuffer.MatricesWeightsKind),changed);
    }
    mesh.setVerticesData(VertexBuffer.MatricesWeightsKind,weights);
    const changed=indices.slice();changed[0]=mesh.skeleton!.bones.length;mesh.setVerticesData(VertexBuffer.MatricesIndicesKind,changed);assert.throws(()=>identifyRuntimeHumanoid(avatar),/索引/);mesh.setVerticesData(VertexBuffer.MatricesIndicesKind,indices);
    mesh.numBoneInfluencers=9;assert.throws(()=>identifyRuntimeHumanoid(avatar),/8个/);mesh.numBoneInfluencers=4;
    const metadata=analyzeManualRoamHumanoid(await jsonFile(ordinary)).metadata,root=avatar.rootNodes[0];
    root.metadata={manualRoamHumanoid:{...metadata,version:2}};assert.throws(()=>identifyRuntimeHumanoid(avatar),/版本/);
    root.metadata={manualRoamHumanoid:metadata};avatar.transformNodes[0].metadata={manualRoamHumanoid:metadata};assert.throws(()=>identifyRuntimeHumanoid(avatar),/重复/);avatar.transformNodes[0].metadata=null;
    assert.equal(identifyRuntimeHumanoid(avatar).metadataSource,'embedded');
    avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('重定向前置校验与采样中途失败均释放新动作组，不留下半成品',async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  try{
    const avatar=await loadInScene(scene),source=await loadInScene(scene,'public/manual-roam/locomotion-v2.glb'),nodes=validateManualRoamRigNodes(source);
    const binding=prepareHumanoidReference(avatar,identifyRuntimeHumanoid(avatar),nodes),original=source.animationGroups[0];
    const broken=original.clone('missing-hips')!;broken.targetedAnimations.splice(broken.targetedAnimations.findIndex(track=>track.animation.targetProperty==='position'),1);
    assert.throws(()=>retargetHumanoidGroup(broken,nodes,binding,'manual-roam-rejected'),/完整绑定/);
    assert.equal(scene.animationGroups.some(group=>group.name==='manual-roam-rejected'),false,'前置校验拒绝不能泄漏动作组');broken.dispose();
    const failing=original.targetedAnimations.find(track=>track.animation.targetProperty==='rotationQuaternion')!.animation;
    t.mock.method(failing,'evaluate',()=>{throw new Error('采样失败');});
    assert.throws(()=>retargetHumanoidGroup(original,nodes,binding,'manual-roam-failed'),/采样失败/);
    assert.equal(scene.animationGroups.some(group=>group.name==='manual-roam-failed'),false);
    avatar.dispose();source.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('自动人物动作生成失败恢复原始参考姿态并释放源资源，允许随后重试',async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.mock.method(globalThis,'fetch',async()=>new Response(await readFile('public/manual-roam/locomotion-v2.manifest.json','utf8')));
  try{
    const avatar=await loadInScene(scene),rest=avatar.skeletons[0].bones.map(bone=>bone.getRestMatrix().clone()),rotations=avatar.transformNodes.map(node=>node.rotationQuaternion?.clone());
    const source=await loadInScene(scene,'public/manual-roam/locomotion-v2.glb');
    t.mock.method(source.animationGroups[0].targetedAnimations.find(track=>track.animation.targetProperty==='rotationQuaternion')!.animation,'evaluate',()=>new Quaternion(Number.NaN,0,0,1));
    await assert.rejects(ManualRoamAvatarAnimator.create(scene,avatar,{sourceUrl:'bad-evaluation://motion',manifestUrl:'bad-evaluation://manifest',loadContainer:async()=>source}),/无效旋转/);
    avatar.skeletons[0].bones.forEach((bone,index)=>assert.ok(bone.getRestMatrix().equals(rest[index])));
    avatar.transformNodes.forEach((node,index)=>assert.deepEqual(node.rotationQuaternion?.asArray(),rotations[index]?.asArray()));
    assert.equal(source.rootNodes[0].isDisposed(),true);assert.equal(scene.animationGroups.some(group=>group.name.startsWith('manual-roam-')),false);
    const retry=await ManualRoamAvatarAnimator.create(scene,avatar,{sourceUrl:'bad-evaluation://motion',manifestUrl:'bad-evaluation://manifest',loadContainer:()=>loadInScene(scene,'public/manual-roam/locomotion-v2.glb')});
    assert.equal(retry.getRigBinding().automatic,true);retry.dispose();avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('普通Xbot不创建IK时Idle脚掌与脚趾保持原平脚，行走仍保留蹬地滚动',async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.mock.method(globalThis,'fetch',async()=>new Response(await readFile('public/manual-roam/locomotion-v2.manifest.json','utf8')));
  try{
    const avatar=await loadInScene(scene),original=identifyRuntimeHumanoid(avatar);
    const referenceUp=new Map(['LeftFoot','RightFoot','LeftToeBase','RightToeBase'].map(name=>[name,Vector3.TransformNormal(Vector3.Up(),Matrix.Invert(original.joints.get(name)!.computeWorldMatrix(true))).normalize()]));
    const motion=await loadInScene(scene,'public/manual-roam/locomotion-v2.glb');
    const animator=await ManualRoamAvatarAnimator.create(scene,avatar,{sourceUrl:'natural-feet://motion',manifestUrl:'natural-feet://manifest',loadContainer:async()=>motion});
    const binding=animator.getRigBinding();animator.sampleIdle();
    for(const [name,up] of referenceUp){
      const actual=Vector3.TransformNormal(up,binding.joints.get(name)!.computeWorldMatrix(true)).normalize();
      assert.ok(actual.y>.999,`${name}无IK站立必须保留平脚，当前倾角${Math.acos(Math.min(1,actual.y))*180/Math.PI}度`);
    }
    const walk=scene.animationGroups.find(group=>group.name.startsWith('manual-roam-')&&group.name.endsWith('WalkForward'))!;
    const sourceWalk=motion.animationGroups.find(group=>group.name==='WalkForward')!,sourceFoot=motion.transformNodes.find(node=>node.name==='LeftFoot')!;
    animator.pause();walk.start(true,0);sourceWalk.start(true,0);const upSamples:Vector3[]=[],sourceRotations:Quaternion[]=[],targetRotations:Quaternion[]=[];
    for(const progress of [0,.25,.5,.75]){
      walk.goToFrame(walk.from+(walk.to-walk.from)*progress);sourceWalk.goToFrame(sourceWalk.from+(sourceWalk.to-sourceWalk.from)*progress);
      const targetWorld=binding.joints.get('LeftFoot')!.computeWorldMatrix(true);upSamples.push(Vector3.TransformNormal(referenceUp.get('LeftFoot')!,targetWorld).normalize());
      const sourceRotation=Quaternion.Identity(),targetRotation=Quaternion.Identity();sourceFoot.computeWorldMatrix(true).decompose(undefined,sourceRotation);targetWorld.decompose(undefined,targetRotation);
      sourceRotations.push(sourceRotation);targetRotations.push(targetRotation);
    }
    assert.ok(upSamples.some(up=>Vector3.Dot(up,upSamples[0])<.98),'脚掌不能被锁死，行走应保留源动作蹬地滚动');
    for(let index=1;index<sourceRotations.length;index++)assert.ok(Math.abs(Math.abs(Quaternion.Dot(sourceRotations[0],sourceRotations[index]))-Math.abs(Quaternion.Dot(targetRotations[0],targetRotations[index])))<1e-5,'只移除静态鞋型偏角，不能改变相邻动作姿态之间的旋转量');
    animator.dispose();avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('普通人物保留8影响权重，拒绝不完整扩展权重和过期索引metadata', async () => {
  const engine=new NullEngine(),scene=new Scene(engine);
  try {
    const avatar=await LoadAssetContainerAsync(new Uint8Array(await readFile(ordinary)),scene,{pluginExtension:'.glb',pluginOptions:{gltf:{animationStartMode:0,skipMaterials:true}}});
    const mesh=avatar.meshes.find(node=>node.skeleton&&node.getTotalVertices()>0)!;
    const weights=mesh.getVerticesData(VertexBuffer.MatricesWeightsKind)!,indices=mesh.getVerticesData(VertexBuffer.MatricesIndicesKind)!;
    mesh.setVerticesData(VertexBuffer.MatricesWeightsKind,Array.from(weights,value=>value*.75));
    mesh.setVerticesData(VertexBuffer.MatricesWeightsExtraKind,Array.from(weights,value=>value*.25));
    mesh.setVerticesData(VertexBuffer.MatricesIndicesExtraKind,Array.from(indices));mesh.numBoneInfluencers=8;
    const before=mesh.getVerticesData(VertexBuffer.MatricesWeightsExtraKind)!.slice();
    assert.equal(identifyRuntimeHumanoid(avatar).joints.size,22);
    assert.deepEqual(mesh.getVerticesData(VertexBuffer.MatricesWeightsExtraKind),before);
    const metadata=analyzeManualRoamHumanoid(await jsonFile(ordinary)).metadata;
    const root=avatar.rootNodes[0];root.metadata={gltf:{extras:{manualRoamHumanoid:metadata}}};
    assert.equal(identifyRuntimeHumanoid(avatar).metadataSource,'embedded');
    metadata.joints.LeftHand=metadata.joints.RightHand;
    assert.throws(()=>identifyRuntimeHumanoid(avatar),/缓存|metadata|映射/);
    root.metadata=null;
    mesh.setVerticesData(VertexBuffer.MatricesWeightsExtraKind,[1]);
    assert.throws(()=>identifyRuntimeHumanoid(avatar),/权重/);
    avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

test('同骨架UE名称和额外中间骨可识别，缺关节与歧义明确拒绝', async () => {
  const json = await jsonFile(ordinary);
  const result = analyzeManualRoamHumanoid(json), joints = result.metadata.joints;
  const names: Record<string,string> = {Hips:'pelvis',Spine:'spine_01',Spine1:'spine_02',Spine2:'spine_03',Neck:'neck_01',Head:'head'};
  for(const side of ['Left','Right']) for(const [part,alias] of Object.entries({Shoulder:'clavicle',Arm:'upperarm',ForeArm:'lowerarm',Hand:'hand',UpLeg:'thigh',Leg:'calf',Foot:'foot',ToeBase:'ball'})) names[side+part]=alias+'_'+(side==='Left'?'l':'r');
  for(const [semantic,index] of Object.entries(joints))json.nodes[index].name=names[semantic];
  assert.equal(Object.keys(analyzeManualRoamHumanoid(json).metadata.joints).length,22);
  const missing = structuredClone(json);missing.nodes[joints.LeftHand].name='unknown';
  assert.throws(()=>analyzeManualRoamHumanoid(missing),/LeftHand/);
  const ambiguous=structuredClone(json),duplicate=ambiguous.nodes.length;
  ambiguous.nodes.push({...ambiguous.nodes[joints.LeftHand],children:[],name:'hand_l'});
  ambiguous.skins[0].joints.push(duplicate);
  assert.throws(()=>analyzeManualRoamHumanoid(ambiguous),/歧义|重名/);
});

test('自动重定向真实普通人物覆盖全部动作轨道，保留名称权重bind并改变真实骨骼', async t => {
  const engine=new NullEngine(),scene=new Scene(engine);
  const load=async(path:string)=>LoadAssetContainerAsync(new Uint8Array(await readFile(path)),scene,{pluginExtension:'.glb',pluginOptions:{gltf:{animationStartMode:0,skipMaterials:true}}});
  t.mock.method(globalThis,'fetch',async()=>new Response(await readFile('public/manual-roam/locomotion-v2.manifest.json','utf8')));
  try {
    const avatar=await load(ordinary),names=avatar.transformNodes.map(node=>node.name),bind=avatar.skeletons[0].bones.map(bone=>bone.getAbsoluteInverseBindMatrix().clone());
    const animator=await ManualRoamAvatarAnimator.create(scene,avatar,{sourceUrl:'ordinary://motion',manifestUrl:'ordinary://manifest',loadContainer:()=>load('public/manual-roam/locomotion-v2.glb')});
    const binding=animator.getRigBinding();
    assert.equal(binding.automatic,true);assert.equal(binding.joints.size,22);assert.ok(Number.isFinite(binding.facingYaw));
    assert.deepEqual(avatar.transformNodes.map(node=>node.name),names);
    avatar.skeletons[0].bones.forEach((bone,i)=>assert.ok(bone.getAbsoluteInverseBindMatrix().equals(bind[i])));
    const tracks=scene.animationGroups.filter(group=>group.name.startsWith('manual-roam-'));
    assert.ok(tracks.length>=17);assert.ok(tracks.every(group=>group.targetedAnimations.length===23));
    animator.sampleIdle();const leg=binding.joints.get('LeftUpLeg')!,before=leg.rotationQuaternion!.clone();
    // Xbot原始单位为厘米；模拟运行时把腿长归一到0.9米，验证实际世界速度下的步频。
    for(let i=0;i<10;i++){animator.update({deltaSeconds:.05,velocityX:0,velocityZ:1.6,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:false,walkSpeed:1.6,worldScale:.9/binding.legLength});scene.animate();}
    const walk=tracks.find(group=>group.name.endsWith('WalkForward'))!;
    const legKeys=walk.targetedAnimations.find(track=>track.target===leg)!.animation.getKeys();
    assert.ok(Math.abs(Quaternion.Dot(before,leg.rotationQuaternion!))<.9999,JSON.stringify({phase:animator.getStatus().phase,before:before.asArray(),after:leg.rotationQuaternion!.asArray(),key0:legKeys[0].value.asArray(),keyQuarter:legKeys[Math.floor(legKeys.length/4)].value.asArray(),legLength:binding.legLength}));
    const fastFrame={deltaSeconds:.05,velocityX:0,velocityZ:5,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:true,walkSpeed:1.6,worldScale:.9/binding.legLength};
    animator.setStrideWarpEnabled(true);for(let i=0;i<5;i++)animator.update(fastFrame);
    assert.ok(animator.getStrideScale()>1,'有IK时可按步幅扩展降低步频');
    animator.setStrideWarpEnabled(false);animator.update(fastFrame);
    assert.equal(animator.getStrideScale(),1,'IK不可用时关闭步幅扩展，按原动作步幅推进相位');
    for(const node of binding.joints.values())assert.ok(node.rotationQuaternion!.asArray().every(Number.isFinite));
    const left=binding.joints.get('LeftArm')!,hand=binding.joints.get('LeftHand')!;
    assert.ok(Vector3.Distance(left.getAbsolutePosition(),hand.getAbsolutePosition())>0);
    animator.dispose();avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

for(const variant of ['A-pose','rotated-90','parent-yaw','helper-bone'] as const)test(`真实普通人物${variant}自动参考校准和全部动作保持有限、几何与bind不变`,async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const load=async(path:string)=>LoadAssetContainerAsync(new Uint8Array(await readFile(path)),scene,{pluginExtension:'.glb',pluginOptions:{gltf:{animationStartMode:0,skipMaterials:true}}});
  t.mock.method(globalThis,'fetch',async()=>new Response(await readFile('public/manual-roam/locomotion-v2.manifest.json','utf8')));
  try{
    const avatar=await load(ordinary),initial=identifyRuntimeHumanoid(avatar),skeleton=avatar.skeletons[0];
    if(variant==='rotated-90'){
      const root=avatar.rootNodes[0] as TransformNode;
      root.rotationQuaternion=Quaternion.RotationAxis(Vector3.Up(),Math.PI/2).multiply(root.rotationQuaternion??Quaternion.Identity());
    }else if(variant==='parent-yaw'){
      const parent=new TransformNode('user-spawn-yaw',scene);parent.rotation.y=.7;
      for(const root of avatar.rootNodes)root.parent=parent;
    }else if(variant==='A-pose'){
      for(const side of ['Left','Right']){
        const node=initial.joints.get(side+'Arm')!,bone=skeleton.bones.find(bone=>bone.getTransformNode()===node)!;
        node.rotationQuaternion=node.rotationQuaternion!.multiply(Quaternion.RotationAxis(Vector3.Forward(),side==='Left'?-.45:.45));
        bone.setRestMatrix(Matrix.Compose(node.scaling,node.rotationQuaternion,node.position));
      }
    }else{
      const hand=initial.joints.get('LeftHand')!,forearm=initial.joints.get('LeftForeArm')!;
      const helper=new TransformNode('arm_roll_helper',scene);helper.parent=forearm;helper.rotationQuaternion=Quaternion.RotationAxis(Vector3.Up(),.22);
      hand.setParent(helper);avatar.transformNodes.push(helper);
      const parentBone=skeleton.bones.find(bone=>bone.getTransformNode()===forearm)!;
      const helperBone=new Bone(helper.name,skeleton,parentBone,Matrix.Compose(helper.scaling,helper.rotationQuaternion,helper.position));helperBone.linkTransformNode(helper);
      const handBone=skeleton.bones.find(bone=>bone.getTransformNode()===hand)!;handBone.setParent(helperBone,false);handBone.setRestMatrix(Matrix.Compose(hand.scaling,hand.rotationQuaternion!,hand.position));
    }
    const originalWorldPos=new Map([...initial.joints].map(([name,node])=>{node.computeWorldMatrix(true);return[name,node.getAbsolutePosition().clone()];}));
    const originalWorldRot=new Map([...initial.joints].map(([name,node])=>{const q=Quaternion.Identity();node.computeWorldMatrix(true).decompose(undefined,q);return[name,q.normalize()];}));
    const binds=skeleton.bones.map(bone=>bone.getAbsoluteInverseBindMatrix().clone());
    const geometry=avatar.meshes.map(mesh=>mesh.getVerticesData(VertexBuffer.PositionKind)?.slice()??null);
    const animator=await ManualRoamAvatarAnimator.create(scene,avatar,{sourceUrl:`${variant}://motion`,manifestUrl:`${variant}://manifest`,loadContainer:()=>load('public/manual-roam/locomotion-v2.glb')});
    const binding=animator.getRigBinding();
    if(variant==='rotated-90')assert.ok(Math.abs(Math.abs(binding.facingYaw)-Math.PI/2)<.01);
    if(variant==='parent-yaw')assert.ok(Math.abs(binding.facingYaw)<.01,'自动朝向不能取消用户出生点旋转');
    for(const side of ['Left','Right']){
      const arm=binding.joints.get(side+'Arm')!,hand=binding.joints.get(side+'Hand')!;arm.computeWorldMatrix(true);hand.computeWorldMatrix(true);
      assert.ok(Math.abs(arm.getAbsolutePosition().y-hand.getAbsolutePosition().y)<binding.legLength*.02,'校准后手臂应接近源T姿态');
    }
    const standingJoints=['Hips','Spine','Spine1','Spine2','Neck','Head','LeftShoulder','RightShoulder','LeftUpLeg','LeftLeg','LeftFoot','LeftToeBase','RightUpLeg','RightLeg','RightFoot','RightToeBase'];
    for(const name of standingJoints){
      const node=binding.joints.get(name)!;node.computeWorldMatrix(true);
      const q=Quaternion.Identity();node.getWorldMatrix().decompose(undefined,q);q.normalize();
      assert.ok(Math.abs(Quaternion.Dot(originalWorldRot.get(name)!,q))>.99999,name+'校准不应把生理曲率与自然站距扭曲为仰头、撅臀或并腿');
    }
    animator.sampleIdle();
    for(const name of standingJoints){
      const node=binding.joints.get(name)!;node.computeWorldMatrix(true);
      assert.ok(Vector3.Distance(originalWorldPos.get(name)!,node.getAbsolutePosition())<1e-4,name+'待机站立位置须保持原始模型姿态');
      const q=Quaternion.Identity();node.getWorldMatrix().decompose(undefined,q);q.normalize();
      assert.ok(Math.abs(Quaternion.Dot(originalWorldRot.get(name)!,q))>.99999,name+'待机站立旋转须保持原始模型姿态');
    }
    for(const side of ['Left','Right']){
      const arm=binding.joints.get(side+'Arm')!,hand=binding.joints.get(side+'Hand')!;arm.computeWorldMatrix(true);hand.computeWorldMatrix(true);
      assert.ok(arm.getAbsolutePosition().y-hand.getAbsolutePosition().y>binding.legLength*.45,'待机站立手臂应自然垂于体侧');
    }
    skeleton.bones.forEach((bone,i)=>assert.ok(bone.getAbsoluteInverseBindMatrix().equals(binds[i])));
    avatar.meshes.forEach((mesh,i)=>assert.deepEqual(mesh.getVerticesData(VertexBuffer.PositionKind),geometry[i]));
    const groups=scene.animationGroups.filter(group=>group.name.startsWith('manual-roam-'));
    for(const group of groups){
      assert.equal(group.targetedAnimations.length,23);
      for(const track of group.targetedAnimations){
        const keys=track.animation.getKeys();assert.ok(keys.every(key=>key.value.asArray().every(Number.isFinite)),group.name);
        if(track.animation.targetProperty==='rotationQuaternion')assert.ok(keys.every(key=>Math.abs(key.value.length()-1)<1e-5),group.name);
      }
      group.start(false,0);group.goToFrame(group.from+(group.to-group.from)*.25);group.pause();
      for(const node of binding.joints.values())assert.ok(node.rotationQuaternion!.asArray().every(Number.isFinite),group.name);
      group.stop();
    }
    animator.dispose();avatar.dispose();
  }finally{scene.dispose();engine.dispose();}
});

function buildHeterogeneousRealisticRig(scene:Scene):AssetContainer {
  const container=new AssetContainer(scene),skeleton=new Skeleton('hetero-skin','hetero-skin',scene);
  const root=new TransformNode('__root__',scene);
  root.rotationQuaternion=Quaternion.Identity();
  container.rootNodes.push(root);container.transformNodes.push(root);
  const armature=new TransformNode('Realistic_Employee',scene);
  armature.parent=root;armature.rotationQuaternion=Quaternion.Identity();container.transformNodes.push(armature);
  const worldPos=new Map<string,Vector3>([
    ['Root',new Vector3(0,0,0)],['pelvis',new Vector3(0,.949,-.005)],
    ['spine_01',new Vector3(0,1.040,-.038)],['spine_02',new Vector3(0,1.110,-.029)],['spine_03',new Vector3(0,1.168,-.041)],
    ['neck_01',new Vector3(0,1.513,.018)],['head',new Vector3(0,1.611,.056)],['head_end',new Vector3(0,1.76,.056)],
  ]);
  for(const [side,s] of [['l',-1],['r',1]] as const){
    worldPos.set(`clavicle_${side}`,new Vector3(s*.023,1.436,.024));
    worldPos.set(`upperarm_${side}`,new Vector3(s*.200,1.403,.018));
    worldPos.set(`lowerarm_${side}`,new Vector3(s*.368,1.213,.013));
    worldPos.set(`hand_${side}`,new Vector3(s*.499,1.083,.193));
    // 五指扇形大张伸直且手腕偏折、掌心斜朝内下方（半立掌）
    worldPos.set(`thumb_01_${side}`,new Vector3(s*.500,1.074,.241));
    worldPos.set(`thumb_02_${side}`,new Vector3(s*.477,1.065,.264));
    worldPos.set(`thumb_03_${side}`,new Vector3(s*.464,1.050,.298));
    worldPos.set(`index_01_${side}`,new Vector3(s*.529,1.039,.296));
    worldPos.set(`index_02_${side}`,new Vector3(s*.533,1.022,.319));
    worldPos.set(`index_03_${side}`,new Vector3(s*.532,1.005,.337));
    worldPos.set(`middle_01_${side}`,new Vector3(s*.547,1.027,.277));
    worldPos.set(`middle_02_${side}`,new Vector3(s*.555,.999,.299));
    worldPos.set(`middle_03_${side}`,new Vector3(s*.558,.975,.318));
    worldPos.set(`ring_01_${side}`,new Vector3(s*.555,1.018,.258));
    worldPos.set(`ring_02_${side}`,new Vector3(s*.566,.992,.274));
    worldPos.set(`ring_03_${side}`,new Vector3(s*.570,.969,.288));
    worldPos.set(`pinky_01_${side}`,new Vector3(s*.557,1.009,.237));
    worldPos.set(`pinky_02_${side}`,new Vector3(s*.563,.988,.245));
    worldPos.set(`pinky_03_${side}`,new Vector3(s*.565,.972,.251));
    // 宽髋长腿、大小腿近1:1等长、初始微屈膝内收、脚骨斜向下
    worldPos.set(`thigh_${side}`,new Vector3(s*.111,.941,-.016));
    worldPos.set(`calf_${side}`,new Vector3(s*.111,.520,.019));
    worldPos.set(`foot_${side}`,new Vector3(s*.102,.094,.005));
    worldPos.set(`ball_${side}`,new Vector3(s*.105,.031,.129));
  }
  const tree:[string,string|null,string][]=[
    ['Root',null,'pelvis'],['pelvis','Root','spine_01'],['spine_01','pelvis','spine_02'],['spine_02','spine_01','spine_03'],
    ['spine_03','spine_02','neck_01'],['neck_01','spine_03','head'],['head','neck_01','head_end'],
  ];
  for(const side of ['l','r'] as const){
    tree.push(
      [`clavicle_${side}`,'spine_03',`upperarm_${side}`],[`upperarm_${side}`,`clavicle_${side}`,`lowerarm_${side}`],
      [`lowerarm_${side}`,`upperarm_${side}`,`hand_${side}`],[`hand_${side}`,`lowerarm_${side}`,`middle_01_${side}`],
      [`thumb_01_${side}`,`hand_${side}`,`thumb_02_${side}`],[`thumb_02_${side}`,`thumb_01_${side}`,`thumb_03_${side}`],[`thumb_03_${side}`,`thumb_02_${side}`,`thumb_03_${side}`],
      [`index_01_${side}`,`hand_${side}`,`index_02_${side}`],[`index_02_${side}`,`index_01_${side}`,`index_03_${side}`],[`index_03_${side}`,`index_02_${side}`,`index_03_${side}`],
      [`middle_01_${side}`,`hand_${side}`,`middle_02_${side}`],[`middle_02_${side}`,`middle_01_${side}`,`middle_03_${side}`],[`middle_03_${side}`,`middle_02_${side}`,`middle_03_${side}`],
      [`ring_01_${side}`,`hand_${side}`,`ring_02_${side}`],[`ring_02_${side}`,`ring_01_${side}`,`ring_03_${side}`],[`ring_03_${side}`,`ring_02_${side}`,`ring_03_${side}`],
      [`pinky_01_${side}`,`hand_${side}`,`pinky_02_${side}`],[`pinky_02_${side}`,`pinky_01_${side}`,`pinky_03_${side}`],[`pinky_03_${side}`,`pinky_02_${side}`,`pinky_03_${side}`],
      [`thigh_${side}`,'pelvis',`calf_${side}`],[`calf_${side}`,`thigh_${side}`,`foot_${side}`],[`foot_${side}`,`calf_${side}`,`ball_${side}`],[`ball_${side}`,`foot_${side}`,`ball_${side}`],
    );
  }
  const nodes=new Map<string,TransformNode>(),bones=new Map<string,Bone>();
  for(const [name,parentName,aimChild] of tree){
    const parentNode=parentName?nodes.get(parentName)!:armature;
    const p=worldPos.get(name)!,tip=worldPos.get(aimChild)!;
    // 异构局部轴：+Y沿骨段指向子关节（与源标准直立XYZ轴完全不同）
    const dir=tip.subtract(p);
    const yAxis=dir.lengthSquared()>1e-6?dir.normalize():Vector3.Up();
    const ref=Math.abs(yAxis.z)<0.9?Vector3.Forward():Vector3.Right();
    const xAxis=Vector3.Cross(yAxis,ref).normalize();
    const zAxis=Vector3.Cross(xAxis,yAxis).normalize();
    const worldRot=Quaternion.FromRotationMatrix(Matrix.FromXYZAxesToRef(xAxis,yAxis,zAxis,Matrix.Identity())).normalize();
    const worldMat=Matrix.Compose(Vector3.One(),worldRot,p);
    const parentInv=Matrix.Invert(parentNode.computeWorldMatrix(true));
    const localMat=worldMat.multiply(parentInv);
    const localScale=Vector3.One(),localRot=Quaternion.Identity(),localTrans=Vector3.Zero();
    localMat.decompose(localScale,localRot,localTrans);
    const node=new TransformNode(name,scene);
    node.parent=parentNode;node.position.copyFrom(localTrans);node.rotationQuaternion=localRot.normalize();
    node.computeWorldMatrix(true);
    nodes.set(name,node);container.transformNodes.push(node);
    const bone=new Bone(name,skeleton,parentName?bones.get(parentName):undefined,Matrix.Compose(Vector3.One(),node.rotationQuaternion,node.position));
    bone.linkTransformNode(node);bones.set(name,bone);
  }
  const mesh=new Mesh('employee-body',scene);mesh.parent=armature;mesh.skeleton=skeleton;mesh.numBoneInfluencers=4;
  const positions:number[]=[],indices:number[]=[],mIndices:number[]=[],mWeights:number[]=[];
  const pushVertex=(pt:Vector3,boneIndex:number)=>{
    const idx=positions.length/3;
    positions.push(pt.x,pt.y,pt.z);
    mIndices.push(boneIndex,0,0,0);mWeights.push(1,0,0,0);
    return idx;
  };
  for(const [side,x] of [['l',-.102],['r',.102]] as const){
    const footIdx=skeleton.bones.findIndex(b=>b.name===`foot_${side}`);
    const ballIdx=skeleton.bones.findIndex(b=>b.name===`ball_${side}`);
    const pts=[
      pushVertex(new Vector3(x-.05,.001,-.05),footIdx),pushVertex(new Vector3(x+.05,.001,-.05),footIdx),
      pushVertex(new Vector3(x-.05,.001,.08),footIdx),pushVertex(new Vector3(x+.05,.001,.08),footIdx),
      pushVertex(new Vector3(x-.045,.001,.18),ballIdx),pushVertex(new Vector3(x+.045,.001,.18),ballIdx),
    ];
    indices.push(pts[0],pts[1],pts[2],pts[1],pts[3],pts[2],pts[2],pts[3],pts[4],pts[3],pts[5],pts[4]);
  }
  const headIdx=skeleton.bones.findIndex(b=>b.name==='head');
  const h0=pushVertex(new Vector3(-.08,1.79,0),headIdx),h1=pushVertex(new Vector3(.08,1.79,0),headIdx),h2=pushVertex(new Vector3(0,1.70,.08),headIdx);
  indices.push(h0,h1,h2);
  mesh.setVerticesData(VertexBuffer.PositionKind,positions);
  mesh.setVerticesData(VertexBuffer.MatricesIndicesKind,mIndices,false,4);
  mesh.setVerticesData(VertexBuffer.MatricesWeightsKind,mWeights,false,4);
  mesh.setIndices(indices);

  // 跨材质分体衣裤接缝夹具：模拟上衣下摆（绑定pelvis/spine_01..02）与内缩裤腰+高髋大腿根（绑定thigh/pelvis）
  const pelvisIdx=skeleton.bones.findIndex(b=>b.name==='pelvis');
  const sp1Idx=skeleton.bones.findIndex(b=>b.name==='spine_01');
  const sp2Idx=skeleton.bones.findIndex(b=>b.name==='spine_02');
  const thighLIdx=skeleton.bones.findIndex(b=>b.name==='thigh_l');
  const thighRIdx=skeleton.bones.findIndex(b=>b.name==='thigh_r');
  const buildRingMesh=(ringName:string,rings:{y:number;rx:number;rz:number;weights:(x:number)=>[number,number,number,number,number,number,number,number]}[])=>{
    const m=new Mesh(ringName,scene);m.parent=armature;m.skeleton=skeleton;m.numBoneInfluencers=4;
    const rPos:number[]=[],rIdx:number[]=[],bIdx:number[]=[],bWts:number[]=[];
    const sectors=16;
    for(const ring of rings){
      for(let s=0;s<sectors;s++){
        const ang=s/sectors*Math.PI*2,x=Math.sin(ang)*ring.rx,z=Math.cos(ang)*ring.rz;
        rPos.push(x,ring.y,z);
        const [i0,i1,i2,i3,w0,w1,w2,w3]=ring.weights(x);
        bIdx.push(i0,i1,i2,i3);bWts.push(w0,w1,w2,w3);
      }
    }
    for(let s=0;s<sectors;s++){
      const n=(s+1)%sectors;
      rIdx.push(s,n,sectors+s,n,sectors+n,sectors+s);
    }
    m.setVerticesData(VertexBuffer.PositionKind,rPos);
    m.setVerticesData(VertexBuffer.MatricesIndicesKind,bIdx,false,4);
    m.setVerticesData(VertexBuffer.MatricesWeightsKind,bWts,false,4);
    m.setIndices(rIdx);
    return m;
  };
  const shirtMesh=buildRingMesh('employee-shirt',[
    {y:.933,rx:.150,rz:.140,weights:()=>[pelvisIdx,sp1Idx,sp2Idx,0,.55,.38,.07,0]},
    {y:1.05,rx:.154,rz:.144,weights:()=>[sp1Idx,sp2Idx,pelvisIdx,0,.55,.35,.10,0]},
  ]);
  const pantsMesh=buildRingMesh('employee-trousers',[
    {y:.895,rx:.158,rz:.132,weights:x=>[x<0?thighLIdx:thighRIdx,pelvisIdx,0,0,.78,.22,0,0]},
    {y:1.04,rx:.116,rz:.095,weights:()=>[pelvisIdx,sp1Idx,0,0,.85,.15,0,0]},
  ]);

  container.meshes.push(mesh,shirtMesh,pantsMesh);container.skeletons.push(skeleton);skeleton.prepare(true);
  return container;
}

test('异构局部轴+深A预屈肘+扇形大张手指+长腿短腰骨骼在跑步与转向跑中保持自然姿态与支撑锁地',async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const load=async(path:string)=>LoadAssetContainerAsync(new Uint8Array(await readFile(path)),scene,{pluginExtension:'.glb',pluginOptions:{gltf:{animationStartMode:0,skipMaterials:true}}});
  t.mock.method(globalThis,'fetch',async()=>new Response(await readFile('public/manual-roam/locomotion-v2.manifest.json','utf8')));
  try{
    const container=buildHeterogeneousRealisticRig(scene);
    const visualRoot=new TransformNode('avatar-visual-root',scene);
    container.rootNodes.forEach(n=>n.parent=visualRoot);
    const rawFingerTips=['thumb_03_l','index_03_l','middle_03_l','ring_03_l','pinky_03_l'].map(name=>container.transformNodes.find(n=>n.name===name)!);
    const fingerSpan=()=>{
      rawFingerTips.forEach(n=>n.computeWorldMatrix(true));
      let span=0;
      for(let i=0;i<rawFingerTips.length;i++)for(let j=i+1;j<rawFingerTips.length;j++){
        span=Math.max(span,Vector3.Distance(rawFingerTips[i].getAbsolutePosition(),rawFingerTips[j].getAbsolutePosition()));
      }
      return span;
    };
    const bindFingerSpan=fingerSpan();
    assert.ok(bindFingerSpan>.12,`合成夹具初始应具备扇形大张五指：${bindFingerSpan.toFixed(3)}m`);

    const animator=await ManualRoamAvatarAnimator.create(scene,container,{
      sourceUrl:'hetero://motion',manifestUrl:'hetero://manifest',enableStrideWarp:true,
      loadContainer:()=>load('public/manual-roam/locomotion-v2.glb'),
    });
    const binding=animator.getRigBinding();
    assert.equal(binding.automatic,true);
    const scale=1.65/1.79;
    visualRoot.rotation.y=binding.facingYaw;
    visualRoot.scaling.setAll(scale);
    visualRoot.computeWorldMatrix(true);

    const ik=new ManualRoamFootIK(container,{
      probeGround:()=>({height:0,normal:Vector3.Up()}),maxCorrection:.28,maxSlopeDegrees:45,
      joints:binding.joints,automatic:true,footReferenceUp:binding.footReferenceUp,
    });
    const leftFoot=binding.joints.get('LeftFoot')!;
    const leftSole=measureManualRoamSole(container,leftFoot,'Left',.065,{joints:binding.joints,automatic:true});
    const pos=(name:string)=>{const n=binding.joints.get(name)!;n.computeWorldMatrix(true);return n.getAbsolutePosition().clone();};
    const angleDeg=(a:Vector3,b:Vector3)=>Math.acos(Math.max(-1,Math.min(1,Vector3.Dot(a.normalizeToNew(),b.normalizeToNew()))))*180/Math.PI;

    const shirtMesh=container.meshes.find(m=>m.name==='employee-shirt') as Mesh;
    const pantsMesh=container.meshes.find(m=>m.name==='employee-trousers') as Mesh;
    const skeleton=container.skeletons[0];
    const measureGarmentSeam=()=>{
      skeleton.prepare(true);
      const sData=shirtMesh.getPositionData(true)!,pData=pantsMesh.getPositionData(true)!;
      const sWm=shirtMesh.computeWorldMatrix(true),pWm=pantsMesh.computeWorldMatrix(true);
      const hipsWorld=pos('Hips');
      let minVerticalOverlap=Infinity,minRadialCover=Infinity,maxThighAboveWaist=-Infinity;
      for(let s=0;s<16;s++){
        const hemPt=Vector3.TransformCoordinates(Vector3.FromArray(sData,s*3),sWm);
        const thighTopPt=Vector3.TransformCoordinates(Vector3.FromArray(pData,s*3),pWm);
        const waistTopPt=Vector3.TransformCoordinates(Vector3.FromArray(pData,(16+s)*3),pWm);
        // 裤腰顶圈须始终高于上衣底摆（垂直正重叠无断层透光），上衣底摆外径须始终包覆内缩裤腰，且高抬大腿根始终位于裤腰顶圈之下不翻出衣摆
        minVerticalOverlap=Math.min(minVerticalOverlap,waistTopPt.y-hemPt.y);
        const hemR=Math.hypot(hemPt.x-hipsWorld.x,hemPt.z-hipsWorld.z);
        const waistR=Math.hypot(waistTopPt.x-hipsWorld.x,waistTopPt.z-hipsWorld.z);
        minRadialCover=Math.min(minRadialCover,hemR-waistR);
        maxThighAboveWaist=Math.max(maxThighAboveWaist,thighTopPt.y-waistTopPt.y);
      }
      return {minVerticalOverlap,minRadialCover,maxThighAboveWaist};
    };

    animator.sampleIdle();
    ik.update({dt:1/60,grounded:true,fly:false,footContacts:{left:1,right:1},speed:0});
    const idleHipsY=pos('Hips').y;
    const idleSp2RelZ=pos('Spine2').z-pos('Hips').z,idleNeckRelZ=pos('Neck').z-pos('Spine2').z;
    const relaxedSpan=fingerSpan()/scale;
    assert.ok(relaxedSpan<bindFingerSpan*.72,`未驱动手指应从扇形大张收拢为自然半握：${bindFingerSpan.toFixed(3)}m -> ${relaxedSpan.toFixed(3)}m`);

    // 先验证行走周期衣摆与裤腰严密贴合无撕裂
    for(let i=0;i<60;i++){
      visualRoot.position.z+=1.6/60;
      animator.update({deltaSeconds:1/60,velocityX:0,velocityZ:1.6,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:false,walkSpeed:1.6,runSpeed:3.2,worldScale:scale});
      scene.animate();
      ik.update({dt:1/60,grounded:true,fly:false,speed:1.6,strideScale:animator.getStrideScale(),footContacts:animator.getFootContacts()});
      const seam=measureGarmentSeam();
      assert.ok(seam.minVerticalOverlap>=.012&&seam.minRadialCover>=.005&&seam.maxThighAboveWaist<=0,`行走周期分体衣摆须严密覆盖裤腰无裂口：overlap=${(seam.minVerticalOverlap*100).toFixed(2)}cm`);
    }

    for(let i=0;i<90;i++){
      visualRoot.position.z+=3.2/60;
      animator.update({deltaSeconds:1/60,velocityX:0,velocityZ:3.2,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:true,walkSpeed:1.6,runSpeed:3.2,worldScale:scale});
      scene.animate();
      ik.update({dt:1/60,grounded:true,fly:false,speed:3.2,strideScale:animator.getStrideScale(),footContacts:animator.getFootContacts()});
    }

    let stanceFrames=0,lockedFrames=0,minAnkleSpan=Infinity,minHipsY=Infinity,maxStanceKnee=0,maxElbowWidth=0,minElbow=180,maxElbow=0,minKneeForward=Infinity;
    let minRunOverlap=Infinity,minRunCover=Infinity,maxRunAboveWaist=-Infinity;
    for(let i=0;i<90;i++){
      visualRoot.position.z+=3.2/60;
      animator.update({deltaSeconds:1/60,velocityX:0,velocityZ:3.2,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:true,walkSpeed:1.6,runSpeed:3.2,worldScale:scale});
      scene.animate();
      const contacts=animator.getFootContacts();
      ik.update({dt:1/60,grounded:true,fly:false,speed:3.2,strideScale:animator.getStrideScale(),footContacts:contacts});
      const dbg=ik.getDebugState().left;
      const seam=measureGarmentSeam();
      minRunOverlap=Math.min(minRunOverlap,seam.minVerticalOverlap);
      minRunCover=Math.min(minRunCover,seam.minRadialCover);
      maxRunAboveWaist=Math.max(maxRunAboveWaist,seam.maxThighAboveWaist);
      if(contacts.left>=.85){
        stanceFrames++;
        if(dbg.locked){
          lockedFrames++;
          const soleMinY=Math.min(...leftSole.sample().map(p=>Vector3.TransformCoordinates(p,leftFoot.computeWorldMatrix(true)).y));
          assert.ok(Math.abs(soleMinY)<.005,`跑步锁地支撑帧鞋底应踩实地面而非浮空滑行：${soleMinY.toFixed(4)}m`);
          minKneeForward=Math.min(minKneeForward,dbg.kneeForward);
        }
        minHipsY=Math.min(minHipsY,pos('Hips').y);
        maxStanceKnee=Math.max(maxStanceKnee,angleDeg(pos('LeftLeg').subtract(pos('LeftUpLeg')),pos('LeftFoot').subtract(pos('LeftLeg'))));
      }
      minAnkleSpan=Math.min(minAnkleSpan,Math.abs(pos('RightFoot').x-pos('LeftFoot').x));
      maxElbowWidth=Math.max(maxElbowWidth,Math.abs(pos('RightForeArm').x-pos('LeftForeArm').x));
      const elbow=angleDeg(pos('LeftForeArm').subtract(pos('LeftArm')),pos('LeftHand').subtract(pos('LeftForeArm')));
      minElbow=Math.min(minElbow,elbow);maxElbow=Math.max(maxElbow,elbow);
      assert.ok(pos('Spine2').z-pos('Hips').z>idleSp2RelZ+.015&&pos('Neck').z-pos('Spine2').z>idleNeckRelZ+.04,'跑步躯干骨盆与腰胸段应顺滑协同微前倾，消除反弓凹腰与上胸僵直');
    }
    assert.ok(stanceFrames>0&&lockedFrames/stanceFrames>=.75,`跑步支撑相须稳定锁地：${lockedFrames}/${stanceFrames}`);
    assert.ok(minAnkleSpan>=.10,`双踝须保持平行步轨防止剪刀腿擦碰：${(minAnkleSpan*100).toFixed(1)}cm`);
    assert.ok(idleHipsY-minHipsY<=.045&&maxStanceKnee<=36,`跑步骨盆与支撑膝须舒展挺拔无半蹲撅臀：drop=${((idleHipsY-minHipsY)*100).toFixed(1)}cm, knee=${maxStanceKnee.toFixed(1)}°`);
    assert.ok(minRunOverlap>=.012&&minRunCover>=.005&&maxRunAboveWaist<=0,`跑步全周期分体上衣下摆与裤腰须严密贴合零透光裂口：overlap=${(minRunOverlap*100).toFixed(2)}cm, cover=${(minRunCover*100).toFixed(2)}cm`);
    assert.ok(minKneeForward>0,'跑步膝盖须始终朝人体正前方屈伸');
    assert.ok(maxElbowWidth<=.43&&minElbow>=78&&maxElbow<=115,`双臂须贴合体侧自然曲肘摆动不架肘：span=${(maxElbowWidth*100).toFixed(1)}cm, elbow=${minElbow.toFixed(1)}°..${maxElbow.toFixed(1)}°`);

    // 验证异构局部轴下的移动转向叠加：向右转(turnDeltaYaw>0)时头部向右偏转、衣摆裤腰闭合且空中后摆脚不发生大幅侧翻崴脚
    const headBaseX=pos('Head').x;
    for(let i=0;i<25;i++){
      visualRoot.position.z+=3.2/60;
      animator.update({deltaSeconds:1/60,velocityX:0,velocityZ:3.2,yaw:0,verticalVelocity:0,grounded:true,jumped:false,fly:false,sprint:true,walkSpeed:1.6,runSpeed:3.2,worldScale:scale,turnDeltaYaw:.45});
      scene.animate();
      animator.applyUpperBodyOverlay();
      const contacts=animator.getFootContacts();
      ik.update({dt:1/60,grounded:true,fly:false,speed:3.2,strideScale:animator.getStrideScale(),footContacts:contacts,movementYawRemaining:.45,turning:true});
      const seam=measureGarmentSeam();
      assert.ok(seam.minVerticalOverlap>=.010&&seam.minRadialCover>=.003&&seam.maxThighAboveWaist<=.002,`转向跑分体衣摆须持续覆盖裤腰无裂口：overlap=${(seam.minVerticalOverlap*100).toFixed(2)}cm`);
      if(contacts.left<.1){
        const soleUp=Vector3.TransformNormal(binding.footReferenceUp!.get('LeftFoot')!,leftFoot.computeWorldMatrix(true)).normalize();
        assert.ok(Math.abs(soleUp.x)<.25,`转向跑空中后摆脚不得大幅侧翻崴脚：soleUp.x=${soleUp.x.toFixed(3)}`);
      }
    }
    assert.ok(pos('Head').x>headBaseX+.01,'异构局部轴骨骼向右转向跑时上身应向弯道内侧(右侧)自然微倾');

    ik.dispose();animator.dispose();container.dispose();visualRoot.dispose();
  }finally{scene.dispose();engine.dispose();}
});

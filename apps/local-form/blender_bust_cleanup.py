"""Run in a NEW background Blender process; never touches the user's open scene."""
import bpy
import json
import math
from pathlib import Path
from mathutils import Vector

OUT=Path(r'D:\DevData\Local3D\experiments\bust-recovery')
OUT.mkdir(parents=True,exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.unit_settings.system='METRIC'
scene.unit_settings.length_unit='MILLIMETERS'
print('Importing a COPY of the failed bust',flush=True)
bpy.ops.wm.stl_import(filepath=str(OUT/'original-main.stl'))
raw=bpy.context.object
raw.name='01_Original_AI_preserved'
raw.scale=(.001,)*3
bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
raw.location.x=-.13
raw.hide_render=True
raw.hide_set(True)
clean=raw.copy();clean.data=raw.data.copy();scene.collection.objects.link(clean)
clean.name='02_Rescue_sculpt_base';clean.location.x=0;clean.hide_render=False;clean.hide_set(False)
bpy.context.view_layer.objects.active=clean
bpy.ops.object.select_all(action='DESELECT');clean.select_set(True)
print('Building reversible surface cleanup modifiers',flush=True)
group=clean.vertex_groups.new(name='Body_and_hair_polish_face_protected')
zs=[v.co.z for v in clean.data.vertices];z0,z1=min(zs),max(zs)
xs=[v.co.x for v in clean.data.vertices];xc=(min(xs)+max(xs))/2
ys=[v.co.y for v in clean.data.vertices];yc=(min(ys)+max(ys))/2
for v in clean.data.vertices:
    height=(v.co.z-z0)/(z1-z0)
    face=height>.67 and abs(v.co.x-xc)<.013 and v.co.y<yc
    group.add([v.index],.2 if face else 1.0,'REPLACE')
smooth=clean.modifiers.new('01 Reduce large ripples (editable)','SMOOTH')
smooth.factor=.65;smooth.iterations=22;smooth.vertex_group=group.name
remesh=clean.modifiers.new('02 Close broken surface (0.35 mm)','REMESH')
remesh.mode='VOXEL';remesh.voxel_size=.00035;remesh.use_smooth_shade=True
polish=clean.modifiers.new('03 Gentle sculpt polish (editable)','SMOOTH')
polish.factor=.45;polish.iterations=6
for p in clean.data.polygons:p.use_smooth=True
mat=bpy.data.materials.new('Neutral clay, no colour texture');mat.diffuse_color=(.48,.53,.60,1)
clean.data.materials.clear();clean.data.materials.append(mat)
raw.data.materials.clear();raw.data.materials.append(mat)
bpy.context.view_layer.update()
evaluated=clean.evaluated_get(bpy.context.evaluated_depsgraph_get())
print('Exporting evaluated cleanup copy',flush=True)
export_props=bpy.ops.wm.stl_export.get_rna_type().properties.keys()
export_kwargs={'filepath':str(OUT/'blender-cleanup.stl'),'export_selected_objects':True,'global_scale':1000}
if 'apply_modifiers' in export_props:export_kwargs['apply_modifiers']=True
bpy.ops.wm.stl_export(**export_kwargs)
# Packed reference stays available in the Image Editor for actual sculpting.
image=bpy.data.images.load(str(OUT/'reference.png'));image.pack()
ref=bpy.data.objects.new('Reference_photo_for_sculpting',None);scene.collection.objects.link(ref)
ref.empty_display_type='IMAGE';ref.data=image;ref.empty_display_size=.13
ref.location=(.14,.025,.05);ref.rotation_euler=(math.pi/2,0,0);ref.hide_render=True
cam_data=bpy.data.cameras.new('Comparison camera');cam=bpy.data.objects.new('Comparison camera',cam_data);scene.collection.objects.link(cam)
cam.location=(.115,-.23,.13);target=Vector((0,0,.05));cam.rotation_euler=(target-Vector(cam.location)).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=.15;scene.camera=cam
scene.render.engine='CYCLES';scene.cycles.device='CPU';scene.cycles.samples=16
scene.render.resolution_x=640;scene.render.resolution_y=720;scene.render.resolution_percentage=100
scene.world=bpy.data.worlds.new('Soft studio');scene.world.use_nodes=True;scene.world.node_tree.nodes['Background'].inputs['Color'].default_value=(.12,.14,.18,1);scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value=.5
for name,pos,power,size in [('Key',(.08,-.16,.22),110,.16),('Fill',(-.14,-.06,.12),70,.14),('Rim',(.02,.14,.18),130,.12)]:
    data=bpy.data.lights.new(name,'AREA');data.energy=power;data.shape='DISK';data.size=size
    obj=bpy.data.objects.new(name,data);scene.collection.objects.link(obj);obj.location=pos;obj.rotation_euler=(target-Vector(pos)).to_track_quat('-Z','Y').to_euler()
scene.view_settings.view_transform='AgX'
for area in bpy.context.screen.areas if bpy.context.screen else []:
    if area.type=='VIEW_3D':
        area.spaces.active.region_3d.view_distance=.2;area.spaces.active.region_3d.view_location=target
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'Bust_recovery_sculpt.blend'))
scene.render.filepath=str(OUT/'cleanup-front.png');bpy.ops.render.render(write_still=True)
clean.hide_render=True;raw.hide_set(False);raw.hide_render=False;raw.location.x=0
scene.render.filepath=str(OUT/'original-front.png');bpy.ops.render.render(write_still=True)
print('Separate Blender comparison and renders completed',flush=True)

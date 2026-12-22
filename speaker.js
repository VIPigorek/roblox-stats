import * as T from './vendor/three.js';

const turn = Math.PI * 2;

function braidedLeadMaterial() {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 64;
  const ctx = tile.getContext('2d');
  ctx.fillStyle = '#795037';
  ctx.fillRect(0, 0, 64, 64);
  ctx.lineWidth = 6;
  for (let row = 0; row < 8; row++) {
    ctx.strokeStyle = row % 2 ? '#f5cb91' : '#c08c5f';
    const y = row * 8;
    for (let x = -16; x < 64; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 8, y + 8);
      ctx.lineTo(x + 16, y);
      ctx.stroke();
    }
  }
  const map = new T.CanvasTexture(tile);
  map.wrapS = T.RepeatWrapping;
  map.repeat.x = 3;
  map.anisotropy = 4;
  map.colorSpace = T.SRGBColorSpace;
  return new T.MeshStandardMaterial({map, roughness: .52, metalness: .62});
}

function leadGeometry(sign, z, stroke) {
  const lug = Math.sqrt(34 ** 2 - z ** 2);
  const path = new T.CatmullRomCurve3([
    new T.Vector3(sign * 93, 10, z),
    new T.Vector3(sign * 89, 15, z),
    new T.Vector3(sign * 76, z > 0 ? 24 : 17, z * 1.65),
    new T.Vector3(sign * 58, (z > 0 ? 17 : 13) + stroke * .53, z * 1.8),
    new T.Vector3(sign * 44, 11 + stroke * .85, z * 1.4),
    new T.Vector3(sign * lug, 10 + stroke, z)
  ]);
  return new T.TubeGeometry(path, 36, 1.35, 10, false);
}

function finish(color, roughness, metalness = 0) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, side: T.DoubleSide });
}

// Broad softboxes give the machined surfaces continuous highlights during rotation.
function studio() {
  const panel = document.createElement('canvas');
  panel.width = 1024;
  panel.height = 512;
  const ctx = panel.getContext('2d');
  ctx.fillStyle = '#11131a';
  ctx.fillRect(0, 0, 1024, 512);
  for (const [x, y, w, h, color] of [
    [60, 85, 280, 62, '#ffffff'], [366, 110, 30, 250, '#e8f3ff'],
    [640, 165, 190, 130, '#fdf4e7'], [903, 45, 70, 265, '#c5d6ff'],
    [40, 350, 240, 14, '#c9d6ff'], [490, 60, 280, 32, '#ffffff']
  ]) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  const map = new T.CanvasTexture(panel);
  map.mapping = T.EquirectangularReflectionMapping;
  map.colorSpace = T.SRGBColorSpace;
  return map;
}

// Filter fine details with mipmaps instead of modelling hundreds of subpixel edges.
function surface(material, type) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 512;
  const ctx = tile.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 512, 512);
  if (type === 'coil') {
    for (let i = 0; i < 64; i++) {
      const strip = ctx.createLinearGradient(0,i*8,0,i*8+8);
      strip.addColorStop(0,'#603123');
      strip.addColorStop(.28,'#ffdea2');
      strip.addColorStop(.65,'#efaa77');
      strip.addColorStop(1,'#80402a');
      ctx.fillStyle = strip;
      ctx.fillRect(0,i*8,512,8);
    }
  } else if (type === 'stitch') {
    ctx.fillStyle = '#19191b';
    ctx.fillRect(0,0,512,512);
    ctx.strokeStyle = '#ded5ba';
    ctx.lineWidth = 162;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(160,256);
    ctx.lineTo(352,256);
    ctx.stroke();
  } else {
    let seed = 43;
    for (let i = 0; i < 512 * 512; i++) {
      seed = Math.imul(1664525, seed) + 1013904223;
      const shade = 160 + (seed >>> 26);
      ctx.fillStyle = 'rgb(' + shade + ',' + shade + ',' + shade + ')';
      ctx.fillRect(i % 512, Math.floor(i / 512), 1, 1);
    }
  }
  const map = new T.CanvasTexture(tile);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = T.RepeatWrapping;
  map.repeat.x = {stitch:112, coil:1, paper:4}[type];
  map.anisotropy = 4;
  material.map = map;
  return material;
}

function eyelet(outer, inner, depth, sides = 48, boreSides = 32) {
  const outline = new T.Shape();
  for (let i = 0; i < sides; i++) {
    const angle = turn*i/sides;
    if (i === 0) outline.moveTo(outer,0);
    else outline.lineTo(outer*Math.cos(angle),outer*Math.sin(angle));
  }
  outline.closePath();
  const hole = new T.Path();
  for (let i = 0; i < boreSides; i++) {
    const angle = -turn*i/boreSides;
    if (i === 0) hole.moveTo(inner,0);
    else hole.lineTo(inner*Math.cos(angle),inner*Math.sin(angle));
  }
  hole.closePath();
  outline.holes.push(hole);
  const geometry = new T.ExtrudeGeometry(outline, {
    depth, bevelSize:.16, bevelThickness:.14, bevelSegments:2
  });
  return geometry.rotateX(-Math.PI/2);
}

function createModel(low) {
  const segments = low ? 48 : 128;
  const assembly = new T.Group();
  const moving = new T.Group();
  assembly.add(moving);
  const rings = [];
  const sections = new T.Group();
  const movingSections = new T.Group();
  assembly.add(sections);
  moving.add(movingSections);
  sections.visible = movingSections.visible = false;
  const suspension = [];
  const ribs = [];
  const steel = finish(0xc5c9cc, .27, .88);
  const casting = finish(0x292a30, .43, .46);
  const rubber = finish(0x19191c, .69);
  const paper = finish(0x38363a, .76);
  if (!low) surface(paper, 'paper');
  const black = finish(0x080809, .68);
  const copper = surface(finish(0xff9358, .31, .48), 'coil');
  const fabric = finish(0x794221, .78);
  const winding = finish(0x75351e, .46, .42);

  function mesh(geometry, material, parent = assembly) {
    const part = new T.Mesh(geometry, material);
    parent.add(part);
    return part;
  }

  // Profiles are radial distance and height in millimetres. A quarter
  // of each turned part can be hidden to expose the motor and gap.
  function lathe(profile, material, parent, flex) {
    const points = profile.map(([r, y]) => new T.Vector2(r, y));
    const geometry = new T.LatheGeometry(points, segments, Math.PI / 2);
    if (material === paper || material === fabric) {
      // Occlusion inside the cone and between the folds of the spider.
      const position = geometry.attributes.position;
      const colors = new T.BufferAttribute(new Float32Array(position.count * 3), 3);
      for (let i = 0; i < position.count; i++) {
        const height = position.getY(i);
        const light = material === paper
          ? .16 + .84 * T.MathUtils.smoothstep(height, 27, 68)
          : .22 + .78 * T.MathUtils.smoothstep(height, 1.8, 6.2);
        colors.setXYZ(i, light, light, light);
      }
      geometry.setAttribute('color', colors);
      material.vertexColors = true;
    }
    // Close both exposed radial faces so the cut shows solid material.
    if (points[0].equals(points.at(-1))) {
      const face = new T.ShapeGeometry(new T.Shape(points.slice(0, -1)));
      const group = parent === moving ? movingSections : sections;
      mesh(face, material, group);
      mesh(face, material, group).rotation.y = -Math.PI / 2;
    }
    if (flex) {
      const positions = geometry.attributes.position.clone();
      for (let i = 0; i < positions.count; i++) {
        const weight = profile[i % profile.length][2];
        positions.setY(i, positions.getY(i) + 18 * weight);
      }
      geometry.morphAttributes.position = [positions];
    }
    if (material === copper) {
      const uv = geometry.attributes.uv;
      const pos = geometry.attributes.position;
      for (let i=0; i<uv.count; i++) uv.setY(i, (pos.getY(i)+65)/53);
    }
    const part = mesh(geometry, material, parent);
    if (flex) suspension.push(part);
    rings.push(part);
    return part;
  }

  function band(inner, outer, bottom, top, material, parent, bevel = .6) {
    const b = Math.min(bevel, (outer - inner) / 3, (top - bottom) / 3);
    return lathe([[inner,bottom],[outer-b,bottom],[outer,bottom+b],[outer,top-b],
      [outer-b,top],[inner,top],[inner,bottom]], material, parent);
  }

  // Ferrite stack, vented pole, top plate, cooling gap and rubber boot.
  band(13, 82, -96, -86, steel, assembly, 2);
  // Keep the mating faces apart even when viewed inside the cutaway.
  band(13, 31, -85.9, -12, steel);
  band(43, 86, -85.9, -63, casting);
  band(43, 86, -62.9, -62, black);
  band(43, 86, -61.9, -39, casting);
  band(13.1, 16, -97, -96.1, black);
  band(74, 79, -97, -96.1, casting);
  const machined = finish(0x737781,.28,.8);
  const socket = eyelet(3.9,1.9,1.1,40,6);
  const vent = eyelet(5.2,3.8,.65);
  const gasket = finish(0x111113,.54);
  for (let i=0; !low && i<12; i++) {
    const angle = (i+.5)*turn/12;
    const ring = mesh(vent,machined);
    ring.position.set(44*Math.cos(angle),-96.9,-44*Math.sin(angle));
    const bore = mesh(new T.CylinderGeometry(3.9,3.9,.18,28),black);
    bore.position.set(ring.position.x,-96.18,ring.position.z);
    const parts = [ring,bore];
    if (i%2===0) {
      const bolt = mesh(socket, casting);
      bolt.position.set(65*Math.cos(angle),-97.3,-65*Math.sin(angle));
      parts.push(bolt);
    }
    ribs.push({angle,parts});
  }
  band(86.1, 90, -87, -38, rubber, assembly, 2);
  band(90.1,91,-85,-82,gasket);
  band(90.1,91,-43,-40,gasket);
  band(90.1,90.7,-64,-61,black);
  band(41, 83, -38.9, -29, steel);
  band(41, 70, -28.9, -26, black);
  // Cooling windows between the top plate and the spider landing.
  for (let i=0; i<16; i++) {
    const angle=(i+.5)*turn/16;
    const spacer=mesh(new T.BoxGeometry(15,7,10),casting);
    spacer.position.set(61*Math.cos(angle),-22.5,-61*Math.sin(angle));
    spacer.rotation.y=angle;
    ribs.push({angle,parts:[spacer]});
  }
  band(53, 78, -18.9, -13, steel);
  band(54, 80, -12.9, -9, casting);
  band(73, 86, -8.9, -3, casting);
  band(77, 86, -2.9, 5, casting);
  band(78,83,5.1,6.6,black);
  band(138, 152, 59, 67, casting);
  band(133, 153, 67.1, 74, rubber, assembly, 2);
  band(152.1, 152.5, 61, 62, black);

  band(149,151,74.1,74.9,gasket);
  band(136,137.5,74.1,74.8,black);
  const shape = new T.Shape();
  shape.moveTo(75, -3);
  shape.lineTo(85, -3);
  shape.bezierCurveTo(116, 10, 134, 27, 149, 60);
  shape.lineTo(137, 60);
  shape.bezierCurveTo(126, 35, 101, 12, 75, 4);
  shape.closePath();
  const rib = new T.ExtrudeGeometry(shape, {depth: 12, bevelEnabled: !low, curveSegments: low ? 4 : 12, bevelThickness: 1.5, bevelSize: 1.4, bevelSegments: 3});
  rib.translate(0, 0, -6);
  for (let i = 0; i < 8; i++) {
    const angle = (i + .5) * turn / 8;
    const support = mesh(rib, casting);
    support.rotation.y = angle;
    if (low) {
      ribs.push({angle, parts:[support]});
      continue;
    }
    const recess = mesh(new T.CylinderGeometry(4.3, 4.3, .45, 28), black);
    recess.position.set(144 * Math.cos(angle), 74, -144 * Math.sin(angle));
    const screw = mesh(socket, machined);
    screw.position.copy(recess.position);
    screw.position.y += .44;
    const fin = mesh(rib, gasket);
    fin.scale.set(1.014, .98, .3);
    fin.rotation.y = angle;
    fin.position.y = 1.8;
    ribs.push({angle, parts:[support, recess, screw, fin]});
  }
  const nut = eyelet(5,2.7,1.45,6);
  const red = finish(0xb1070b,.3);
  const braid = braidedLeadMaterial();
  for (const sign of [-1, 1]) {
    const mount = mesh(new T.BoxGeometry(15, 8, 24), casting);
    mount.position.set(sign * 91, 4, 0);
    for (const z of [-6, 6]) {
      const post = mesh(new T.CylinderGeometry(4.2, 4.2, 21, 24), steel);
      post.position.set(sign * 93, -9, z);
      const tip = mesh(new T.CylinderGeometry(4.4, 4.4, 3, 24), z > 0 ? red : black);
      tip.position.set(sign * 93, -17, z);
      const clamp = mesh(nut, machined);
      clamp.position.set(sign * 93,8.2,z);
      const collar = mesh(new T.CylinderGeometry(4.65,4.65,3,32),z>0 ? red : black);
      collar.position.set(sign*93,-2,z);
      const plunger = mesh(new T.CylinderGeometry(3.4,3.4,5,32),steel);
      plunger.position.set(sign*93,-21,z);
      const button = mesh(new T.CylinderGeometry(4.6,4.6,2,32),machined);
      button.position.set(sign*93,-24,z);
      const entry = mesh(eyelet(3.2,2.4,.65),steel);
      entry.rotation.z = -sign*Math.PI/2;
      entry.position.set(sign*97,-10,z);
      const opening = mesh(new T.CylinderGeometry(2.45,2.45,.35,32),black);
      opening.rotation.z = Math.PI/2;
      opening.position.set(sign*97.35,-10,z);
      const lug = mesh(new T.CylinderGeometry(3, 3, 3.5, 20), steel);
      lug.position.set(sign * 93, 9, z);
      const solder = mesh(new T.SphereGeometry(2.4, 20, 12), steel, moving);
      solder.position.set(sign * Math.sqrt(34 ** 2 - z ** 2), 10, z);
      // Enamelled tails follow the former from each solder pad into the winding.
      const tail = new T.CatmullRomCurve3([
        new T.Vector3(sign*33.5,10,z),
        new T.Vector3(sign*33.7,7,z*1.12),
        new T.Vector3(sign*33.9,-7,z*1.12),
        new T.Vector3(sign*34.8,-12.5,z)
      ]);
      mesh(new T.TubeGeometry(tail,18,.48,8,false),finish(0xe28343,.32,.6),moving);
      // Reuse the suspension's displacement so the terminal stays fixed
      // while the solder joint follows the coil without rebuilding tubes.
      const lead = leadGeometry(sign, z, 0);
      const raised = leadGeometry(sign, z, 18);
      lead.morphAttributes.position = [raised.attributes.position];
      lead.morphAttributes.normal = [raised.attributes.normal];
      suspension.push(mesh(lead, braid));
    }
  }

  band(33, 34, -66, 15, winding, moving);
  band(34.1, 36, -65, -12, copper, moving);
  const spider = Array.from({length: 65}, (_, i) => {
    const t = i / 64;
    return [34 + 44*t, 4 + 2.2*Math.sin(turn*5*t), 1-t];
  });
  lathe(spider, fabric, assembly, true);
  lathe(spider.map(([r,y,w]) => [r,y-3.1,w]),finish(0x895022,.76),assembly,true);
  band(34.1,36,1.4,5.3,winding,moving);
  band(34.1,36,-1,1.3,black,moving);
  lathe([[33,15],[38,17],[53,25],[74,39],[92,57],[102,71],[108,72],[108,74],
    [101,74],[90,59],[72,41],[51,27],[33,18],[33,15]], paper, moving);
  const roll = Array.from({length: 49}, (_, i) => {
    const a = i * Math.PI / 48;
    return [120 - 16*Math.cos(a), 73 + 17*Math.sin(a), (1+Math.cos(a))/2];
  });
  lathe(roll, rubber, assembly, true);
  band(101, 104, 74.1, 74.5, black, moving);
  const thread=surface(finish(0xc3b691,.74),'stitch');
  lathe([[101,74.65],[103,74.65]],thread,moving);
  lathe([[104,74.8],[105.5,74.8]],thread,moving);
  const cap = Array.from({length: 30}, (_, i) => {
    const t = i / 29;
    return [59*t, 65 - 32*t*t];
  });
  lathe(cap, finish(0x141418,.51,.28), moving);
  band(58.6,60.3,32.7,34.2,black,moving);
  const label = document.createElement('canvas');
  label.width = 512;
  label.height = 192;
  const ink = label.getContext('2d');
  ink.fillStyle = '#ececed';
  ink.textAlign = 'center';
  ink.font = 'italic 900 79px Arial';
  ink.fillText('SUNDOWN',256,86);
  ink.font = 'italic 900 66px Arial';
  ink.fillText('A U D I O',256,154);
  const decal = new T.PlaneGeometry(77,29,32,12);
  decal.rotateX(-Math.PI/2);
  const vertices = decal.attributes.position;
  for (let i=0; i<vertices.count; i++) {
    vertices.setY(i,65.3 - 32*(vertices.getX(i)**2 + vertices.getZ(i)**2)/59**2);
  }
  const logo = mesh(decal,new T.MeshBasicMaterial({map:new T.CanvasTexture(label),transparent:true}),moving);
  return {
    assembly,
    setCut(cut) {
      sections.visible = movingSections.visible = cut;
      logo.visible = !cut;
      for (const part of rings) {
        const count = part.geometry.index.count;
        part.geometry.setDrawRange(0, cut ? count * .75 : count);
      }
      for (const {angle,parts} of ribs) {
        for (const part of parts) part.visible = !cut || angle < 1.5*Math.PI;
      }
    },
    stroke(mm) {
      moving.position.y = mm;
      for (const part of suspension) part.morphTargetInfluences[0] = mm / 18;
    }
  };
}

export function createSpeaker(canvas, low = false) {
  const renderer = new T.WebGLRenderer({canvas, alpha:true, antialias:true});
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(32,1,300,1600);
  let model = createModel(low);
  scene.add(model.assembly);
  scene.environment = low ? null : studio();
  scene.environmentIntensity = 1.25;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  scene.add(new T.HemisphereLight(0xfffaff,0x9996a3,.67));
  function light(color, strength, x,y,z) {
    const lamp = new T.DirectionalLight(color,strength);
    lamp.position.set(x,y,z);
    scene.add(lamp);
  }
  light(0xfff7ee,2.7,-3,5,3);
  light(0xafcaff,6,2,2,-3);
  light(0xf8faff,1.1,4,-1,3);
  light(0xffbc82,2.5,-3,.5,-2);
  light(0xd6ff91,2.1,4,1,-1);
  light(0x9eb7d5,1.9,-1,-5,-3);
  const accents = scene.children.filter(item => item.isDirectionalLight).slice(2);
  for (const lamp of accents) lamp.visible = !low;
  let cut = false;
  let azimuth = 0;
  let elevation = .43;
  let drag;
  let dirty = true;
  let lastStroke;
  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId);
    drag = [event.clientX,event.clientY];
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  canvas.addEventListener('pointermove', event => {
    if (!drag) return;
    azimuth -= (event.clientX-drag[0])*.012;
    elevation = T.MathUtils.clamp(elevation+(event.clientY-drag[1])*.009,-1.45,1.57);
    drag = [event.clientX,event.clientY];
    dirty = true;
  });
  return {
    quality(enabled) {
      if (enabled === low) return;
      low = enabled;
      const old = model.assembly;
      scene.remove(old);
      const resources = new Set();
      old.traverse(part => {
        if (!part.isMesh) return;
        resources.add(part.geometry);
        resources.add(part.material);
        if (part.material.map) resources.add(part.material.map);
      });
      for (const resource of resources) resource.dispose();
      scene.environment?.dispose();
      scene.environment = low ? null : studio();
      for (const lamp of accents) lamp.visible = !low;
      model = createModel(low);
      model.setCut(cut);
      scene.add(model.assembly);
      dirty = true;
    },
    view(name) {
      cut = name === 'cut' || name === 'leads';
      model.setCut(cut);
      azimuth = {front:0, body:0, cut:Math.PI/4, leads:.34, rear:.25}[name];
      elevation = {front:1.5707,body:.43,cut:.18,leads:.08,rear:-1.14}[name];
      dirty = true;
    },
    render(stroke, zoom = 1) {
      if (camera.zoom !== zoom) {
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
        dirty = true;
      }
      const scale = low ? Math.min(1, 540 / canvas.clientWidth) : T.MathUtils.clamp(devicePixelRatio,1.5,2);
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (!width || !height) return;
      if (canvas.width!==width || canvas.height!==height) {
        renderer.setSize(width,height,false);
        camera.aspect=width/height;
        camera.updateProjectionMatrix();
        dirty=true;
      }
      if (!dirty && Math.abs(lastStroke-stroke)<.025) return;
      const radius = (610 + 72*Math.abs(Math.sin(elevation))) / Math.min(1,camera.aspect);
      const focus = 12*Math.cos(elevation);
      camera.position.setFromSphericalCoords(radius,Math.PI/2-elevation,azimuth);
      camera.position.y += focus;
      camera.lookAt(0,focus,0);
      model.stroke(stroke);
      renderer.render(scene,camera);
      lastStroke=stroke;
      dirty=false;
    }
  };
}

import * as T from './vendor/three.js';

const turn = Math.PI * 2;
const segments = 128;

function finish(color, roughness, metalness = 0) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, side: T.DoubleSide });
}

function createModel() {
  const assembly = new T.Group();
  const moving = new T.Group();
  assembly.add(moving);
  const rings = [];
  const suspension = [];
  const ribs = [];
  const steel = finish(0xaaaeb5, .25, .75);
  const casting = finish(0x292a30, .43, .46);
  const rubber = finish(0x19191c, .69);
  const paper = finish(0x232226, .83);
  const grain = new Uint8Array(256 * 256);
  for (let i = 0; i < grain.length; i++) grain[i] = Math.random() * 255;
  const texture = new T.DataTexture(grain, 256, 256, T.RedFormat);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.repeat.set(6, 1);
  texture.needsUpdate = true;
  paper.bumpMap = texture;
  paper.bumpScale = .32;
  casting.bumpMap = texture;
  casting.bumpScale = .12;
  const black = finish(0x080809, .68);
  const copper = finish(0xc6672a, .32, .55);
  const fabric = finish(0xc38942, .78);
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
    if (flex) {
      const positions = geometry.attributes.position.clone();
      for (let i = 0; i < positions.count; i++) {
        const weight = profile[i % profile.length][2];
        positions.setY(i, positions.getY(i) + 18 * weight);
      }
      geometry.morphAttributes.position = [positions];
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
  band(13, 31, -87, -12, steel);
  band(43, 87, -86, -39, casting);
  band(86, 90, -87, -38, rubber, assembly, 2);
  band(41, 83, -39, -29, steel);
  band(41, 70, -29, -26, black);
  band(49, 68, -26, -19, casting);
  band(53, 78, -19, -13, steel);
  band(54, 80, -13, -9, casting);
  band(73, 86, -9, -3, casting);
  band(77, 86, -3, 5, casting);
  band(138, 152, 59, 67, casting);
  band(133, 153, 67, 74, rubber, assembly, 2);
  band(150, 152, 61, 62, black);

  const shape = new T.Shape();
  shape.moveTo(75, -3);
  shape.lineTo(85, -3);
  shape.bezierCurveTo(116, 10, 134, 27, 149, 60);
  shape.lineTo(137, 60);
  shape.bezierCurveTo(126, 35, 101, 12, 75, 4);
  shape.closePath();
  const rib = new T.ExtrudeGeometry(shape, {depth: 12, bevelThickness: 1.5, bevelSize: 1.4, bevelSegments: 3});
  rib.translate(0, 0, -6);
  for (let i = 0; i < 8; i++) {
    const angle = (i + .5) * turn / 8;
    const support = mesh(rib, casting);
    support.rotation.y = angle;
    const recess = mesh(new T.CylinderGeometry(4.3, 4.3, .45, 28), black);
    recess.position.set(144 * Math.cos(angle), 74, -144 * Math.sin(angle));
    const screw = mesh(new T.CylinderGeometry(2.5, 2.5, .55, 6), casting);
    screw.position.copy(recess.position);
    ribs.push({angle, parts:[support, recess, screw]});
  }
  for (const sign of [-1, 1]) {
    const mount = mesh(new T.BoxGeometry(15, 8, 24), casting);
    mount.position.set(sign * 91, 4, 0);
    for (const z of [-6, 6]) {
      const post = mesh(new T.CylinderGeometry(4.2, 4.2, 21, 24), steel);
      post.position.set(sign * 93, -9, z);
      const tip = mesh(new T.CylinderGeometry(4.4, 4.4, 3, 24), z > 0 ? finish(0xc92d28,.42) : black);
      tip.position.set(sign * 93, -17, z);
    }
  }

  band(33, 34, -66, 19, winding, moving);
  band(34, 36, -65, -12, copper, moving);
  for (let i = 0; i < 32; i++) band(36, 36.3, -64+i*1.6, -63.6+i*1.6, winding, moving);
  const spider = Array.from({length: 65}, (_, i) => {
    const t = i / 64;
    return [34 + 44*t, 4 + 2.2*Math.sin(turn*5*t), 1-t];
  });
  lathe(spider, fabric, assembly, true);
  lathe([[33,15],[38,17],[53,25],[74,39],[92,57],[102,71],[108,72],[108,74],
    [101,74],[90,59],[72,41],[51,27],[33,18],[33,15]], paper, moving);
  const roll = Array.from({length: 49}, (_, i) => {
    const a = i * Math.PI / 48;
    return [120 - 16*Math.cos(a), 73 + 17*Math.sin(a), (1+Math.cos(a))/2];
  });
  lathe(roll, rubber, assembly, true);
  band(99, 104, 71, 74.4, black, moving);
  band(101, 102, 74.4, 74.8, casting, moving);
  const cap = Array.from({length: 30}, (_, i) => {
    const t = i / 29;
    return [59*t, 65 - 32*t*t];
  });
  lathe(cap, finish(0x18181b,.34,.15), moving);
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

export function createSpeaker(canvas) {
  const renderer = new T.WebGLRenderer({canvas, alpha:true, antialias:true});
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(32,1,1,1600);
  const model = createModel();
  scene.add(model.assembly);
  scene.add(new T.HemisphereLight(0xfffaff,0x9996a3,1.35));
  function light(color, strength, x,y,z) {
    const lamp = new T.DirectionalLight(color,strength);
    lamp.position.set(x,y,z);
    scene.add(lamp);
  }
  light(0xfff7ee,3.8,-3,5,3);
  light(0xb8ccff,5,2,2,-3);
  light(0xf8faff,1.6,4,-1,3);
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
    view(name) {
      model.setCut(name==='cut');
      azimuth = name==='cut' ? Math.PI/4 : 0;
      elevation = {front:1.5707,body:.43,cut:.18}[name];
      dirty = true;
    },
    render(stroke) {
      const width = Math.round(canvas.clientWidth * Math.min(devicePixelRatio,2));
      const height = Math.round(canvas.clientHeight * Math.min(devicePixelRatio,2));
      if (!width || !height) return;
      if (canvas.width!==width || canvas.height!==height) {
        renderer.setSize(width,height,false);
        camera.aspect=width/height;
        camera.updateProjectionMatrix();
        dirty=true;
      }
      if (!dirty && Math.abs(lastStroke-stroke)<.025) return;
      const radius = (641 + 42*Math.sin(elevation)) / Math.min(1,camera.aspect);
      const focus = 20*Math.cos(elevation);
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

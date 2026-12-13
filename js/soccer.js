// כדורגל מכוניות: כדור, שערים, ניקוד ושעון.
// המארח קובע את התוצאה, השעון ומיקום הכדור. כל שחקן מריץ את הכדור גם אצלו, ומי שנוגע בכדור "תובע" אותו
// לרגע קצר: המכונית שלו מזיזה את הכדור מיד על המסך שלו, והמארח מקבל ממנו את המצב החדש.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { G_WORLD, G_KIN, G_CAR, G_BALL, P as CP } from './car.js?v=1797192205';

export const TEAMS = [{ n: 'הכחולים', one: 'כחולים', c: '#2f9bff' }, { n: 'האדומים', one: 'אדומים', c: '#ff4055' }];
export const BALL_R = 1.9;
const GRAV = 15, VMAX = 56, MATCH = 180, OVERTIME = 90;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (x) => Math.round(x * 100) / 100;
const _l = new CANNON.Vec3(), _q = new CANNON.Quaternion();

// טקסטורת כדורגל: 12 מחומשים כהים ותפרים ביניהם, מחושבת על פני כדור
let ballTex = null;
function makeBallTex() {
  if (ballTex) return ballTex;
  const f = (1 + Math.sqrt(5)) / 2, V = [];
  for (const a of [-1, 1]) for (const b of [-f, f]) V.push([0, a, b], [a, b, 0], [b, 0, a]);
  const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const pent = V.map(unit), hexa = [];
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
    const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (d(V[i], V[j]) < 2.1 && d(V[j], V[k]) < 2.1 && d(V[i], V[k]) < 2.1) hexa.push(unit([0, 1, 2].map((c) => V[i][c] + V[j][c] + V[k][c])));
  }
  const W = 512, Hh = 256, c = document.createElement('canvas');
  c.width = W; c.height = Hh;
  const g = c.getContext('2d'), img = g.createImageData(W, Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const th = (y / Hh) * Math.PI, ph = (x / W) * Math.PI * 2, p = [-Math.cos(ph) * Math.sin(th), Math.cos(th), Math.sin(ph) * Math.sin(th)];
    let a = -2, b = -2, isP = false;
    const test = (q, pe) => { const s = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + (pe ? -0.018 : 0); if (s > a) { b = a; a = s; isP = pe; } else if (s > b) b = s; };
    for (const q of pent) test(q, true);
    for (const q of hexa) test(q, false);
    const col = a - b < 0.012 ? [70, 78, 96] : isP ? [28, 32, 44] : [240, 244, 250], o = (y * W + x) * 4;
    img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  ballTex = new THREE.CanvasTexture(c);
  ballTex.colorSpace = THREE.SRGBColorSpace;
  ballTex.anisotropy = 4;
  return ballTex;
}

export class Soccer {
  // fx: goal(team, scorer), place(), kick(speed, pos), bounce(speed), overtime()
  constructor(game, net, fx) {
    this.game = game; this.net = net; this.fx = fx;
    this.P = game.level.pitch;
    this.score = [0, 0]; this.clock = MATCH; this.over = false; this.ot = false; this.endAt = null;
    this.kt = 0;          // זמן הבעיטה הבאה (0 = תחילת המשחק)
    this.placed = 0;      // לאיזו בעיטה כבר סידרנו את המכוניות
    this.hidden = false;
    this.owner = -1; this.seqs = {}; this.touch = [null, null]; this.lastTeam = -1; // מארח
    this.own = 0; this.seq = 0; this.heldT = 0;                                     // שחקן שתבע את הכדור
    this.err = new THREE.Vector3();

    const mat = new CANNON.Material('ball'), w = game.world;
    w.addContactMaterial(new CANNON.ContactMaterial(mat, game.groundMat, { friction: 0.25, restitution: 0.7 }));
    w.addContactMaterial(new CANNON.ContactMaterial(mat, game.carMat, { friction: 0.12, restitution: 0.4 }));
    const b = (this.b = new CANNON.Body({ mass: 26, material: mat, shape: new CANNON.Sphere(BALL_R), linearDamping: 0.14, angularDamping: 0.35, collisionFilterGroup: G_BALL, collisionFilterMask: G_WORLD | G_KIN | G_CAR }));
    b.allowSleep = false;
    b.position.set(0, BALL_R, 0);
    w.addBody(b);
    b.addEventListener('collide', (e) => this.onCollide(e));
    this.pos = new THREE.Vector3(0, BALL_R, 0); this.prev = this.pos.clone(); this.vel = b.velocity;

    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 40, 26), new THREE.MeshStandardMaterial({ map: makeBallTex(), roughness: 0.45, metalness: 0.05, envMapIntensity: 0.6 }));
    this.mesh.castShadow = true;
    // טבעת על הרצפה מתחת לכדור: מראה איפה הוא עומד ליפול
    this.ring = new THREE.Mesh(new THREE.RingGeometry(BALL_R * 0.95, BALL_R * 1.15, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }));
    game.scene.add(this.mesh, this.ring);
  }

  playing(t) { return t >= this.kt && this.endAt === null && !this.over; }
  locked(t) { return this.over || (t < this.kt && t >= this.kt - 3); }

  // נגיעה של מכונית שרצה אצלי (שלי, או בוט אצל המארח)
  onCollide(e) {
    const r = e.body.remote, v = this.b.velocity;
    if (!r) { const sp = Math.abs(v.dot(e.contact.ni)); if (sp > 6) this.fx.bounce(sp); return; }
    if (!this.playing(this.game.tRace) || this.hidden) return;
    const c = e.body, n = new THREE.Vector3(this.b.position.x - c.position.x, (this.b.position.y - c.position.y) * 0.55, this.b.position.z - c.position.z).normalize();
    const rel = (c.velocity.x - v.x) * n.x + (c.velocity.y - v.y) * n.y + (c.velocity.z - v.z) * n.z;
    this.touched(r.id);
    if (rel < 1) return;
    // הכדור יוצא קצת יותר מהר מהמכונית שפגעה בו, עם הרמה קלה
    const k = rel * 1.22 + 2.5;
    v.x += n.x * k; v.y += n.y * k + Math.min(4.5, rel * 0.16); v.z += n.z * k;
    v.y = Math.min(v.y, 19);
    this.fx.kick(rel, this.b.position);
  }

  touched(id) {
    const t = this.game.teamOf(id) ?? 0;
    this.touch[t] = { id, t: this.game.tRace }; this.lastTeam = t;
    if (this.net.isHost) this.owner = id;
    else { this.seq++; this.own = this.hold(); this.heldT = 0; }
  }
  // כמה זמן מתעלמים מהמארח אחרי נגיעה: עד שהמצב שלו כבר כולל אותה
  hold() { return clamp(((this.net.bestRtt < 5000 ? this.net.bestRtt : 120) / 1000) * 1.6 + 0.15, 0.25, 0.75); }

  // האם המכונית שלי צמודה לכדור (כדרור – אין אירוע התנגשות חדש)
  near(body) {
    body.quaternion.conjugate(_q);
    this.b.position.vsub(body.position, _l);
    _q.vmult(_l, _l);
    const dx = Math.max(0, Math.abs(_l.x) - CP.half[0]), dy = Math.max(0, Math.abs(_l.y - CP.boxY) - CP.half[1]), dz = Math.max(0, Math.abs(_l.z) - CP.half[2]);
    return Math.hypot(dx, dy, dz) < BALL_R + 0.18;
  }

  // לפני כל צעד פיזיקה
  step(t) {
    const b = this.b;
    this.prev.set(b.position.x, b.position.y, b.position.z);
    if (t < this.kt) { // מחכים לבעיטה: הכדור במרכז (ומוסתר בזמן החגיגה)
      b.position.set(0, BALL_R, 0); b.velocity.setZero(); b.angularVelocity.setZero();
      this.prev.set(0, BALL_R, 0); this.err.set(0, 0, 0);
      return;
    }
    b.force.y += b.mass * (CP.gravity - GRAV); // הכדור צף יותר ממכונית
    const sp = b.velocity.length();
    if (sp > VMAX) b.velocity.scale(VMAX / sp, b.velocity);
    // כדור איטי שנצמד לקיר מתגלגל ממנו פנימה, כדי שלא ייתקע שם
    if (sp < 7) {
      const P = this.P, p = b.position, e = BALL_R + 1.4, k = b.mass * 5;
      if (Math.abs(p.x) > P.W / 2 - e) b.force.x -= Math.sign(p.x) * k;
      if (Math.abs(p.z) > P.L / 2 - e && Math.abs(p.x) > P.GW / 2) b.force.z -= Math.sign(p.z) * k;
      if (Math.abs(p.x) + Math.abs(p.z) > P.W / 2 + P.L / 2 - P.C - e * 1.4) { b.force.x -= Math.sign(p.x) * k * 0.7; b.force.z -= Math.sign(p.z) * k * 0.7; }
    }
  }

  frame(dt, t, alpha) {
    const b = this.b, P = this.P, G = this.game;
    this.hidden = (t < this.kt - 3 && this.kt > 0) || this.endAt !== null;
    b.collisionResponse = !this.hidden;
    if (this.net.isHost) this.hostFrame(dt, t);
    else {
      this.own -= dt;
      if (!this.hidden && this.playing(t) && this.near(G.car.body)) {
        this.heldT += dt;
        if (this.own <= 0 || this.heldT > 0.5) { this.heldT = 0; this.seq++; }
        this.own = this.hold();
      }
      if (this.own <= 0) { // מתקרבים בהדרגה למיקום של המארח
        const k = 1 - Math.exp(-11 * dt);
        b.position.x += this.err.x * k; b.position.y += this.err.y * k; b.position.z += this.err.z * k;
        this.prev.addScaledVector(this.err, k);
        this.err.multiplyScalar(1 - k);
      }
    }
    if (t >= this.kt - 3 && this.placed !== this.kt && !this.over) { this.placed = this.kt; this.fx.place(); }
    // הכדור לא יכול לצאת מהמגרש גם אם משהו השתבש
    if (Math.abs(b.position.x) > P.W / 2 + 3 || Math.abs(b.position.z) > P.L / 2 + P.GD + 3 || b.position.y < -3 || b.position.y > 40) { b.position.set(0, 6, 0); b.velocity.setZero(); }

    this.pos.copy(this.prev).lerp(G.tmpV.set(b.position.x, b.position.y, b.position.z), alpha);
    this.mesh.visible = this.ring.visible = !this.hidden;
    this.mesh.position.copy(this.pos);
    this.mesh.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    this.ring.position.set(this.pos.x, 0.07, this.pos.z);
    const h = clamp((this.pos.y - BALL_R) / 12, 0, 1);
    this.ring.scale.setScalar(1 + h * 0.8);
    this.ring.material.opacity = 0.25 + h * 0.55;
  }

  hostFrame(dt, t) {
    if (this.over) return;
    if (this.endAt !== null) { if (t >= this.endAt) this.over = true; return; }
    if (!this.playing(t)) return;
    const b = this.b, P = this.P;
    if (this.near(this.game.car.body)) { const tm = this.game.teamOf(0) ?? 0; this.owner = 0; this.lastTeam = tm; this.touch[tm] = { id: 0, t }; }
    this.clock -= dt;
    if (Math.abs(b.position.z) > P.L / 2 + BALL_R * 0.6 && Math.abs(b.position.x) < P.GW / 2 && b.position.y < P.GH) { this.goal(b.position.z > 0 ? 0 : 1, t); return; }
    const n = [0, 1].map((k) => this.game.order.filter((id) => this.game.teamOf(id) === k).length);
    if (!n[0] || !n[1]) { this.over = true; return; } // קבוצה שלמה יצאה
    if (!this.ot && this.clock <= 0) {
      if (this.score[0] !== this.score[1]) this.over = true;
      else { this.ot = true; this.clock = 0; this.fx.overtime(); }
    } else if (this.ot && this.clock <= -OVERTIME) this.over = true;
  }

  goal(team, t) {
    this.score[team]++;
    const h = this.touch[team];
    this.scorer = h && t - h.t < 10 ? h.id : -1; // בלי נגיעה של הקבוצה = שער עצמי
    this.touch = [null, null]; this.owner = -1;
    if (this.ot) this.endAt = r2(t + 2); else this.kt = r2(t + 5);
    this.fx.goal(team, this.scorer);
  }

  // מה נוסף להודעת המצב שלי
  pack(t) {
    const p = this.b.position, v = this.b.velocity;
    const ball = [r2(t), r2(p.x), r2(p.y), r2(p.z), r2(v.x), r2(v.y), r2(v.z)];
    if (this.net.isHost) return [...ball, this.score[0], this.score[1], this.kt, Math.round(this.clock * 10) / 10, (this.over ? 1 : 0) | (this.ot ? 2 : 0) | (this.endAt !== null ? 4 : 0), this.scorer ?? -1, this.lastTeam];
    return this.own > 0 && this.playing(t) ? [...ball, this.seq] : [];
  }

  onState(id, d, t) {
    if (d.length < 23) return;
    const host = this.net.isHost, age = clamp(t - d[15], 0, 0.3), b = this.b;
    if (host) {
      if (d[15] < this.kt || !this.playing(t)) return;
      if (d[22] > (this.seqs[id] || 0)) { this.seqs[id] = d[22]; this.touched(id); } else if (this.owner !== id) return;
      this.put(d, age);
      return;
    }
    if (id !== 0 || d.length < 29) return;
    const s = [d[22], d[23]], up = s[0] > this.score[0] ? 0 : s[1] > this.score[1] ? 1 : -1, first = !this.heard;
    this.heard = true;
    this.score = s; this.clock = d[25]; this.lastTeam = d[28];
    if (d[24] !== this.kt) { this.kt = d[24]; this.own = 0; }
    const ot = !!(d[26] & 2);
    if (ot && !this.ot && !first) this.fx.overtime();
    this.ot = ot;
    this.endAt = d[26] & 4 ? this.endAt ?? t + 2 : null;
    if (up >= 0 && !first) { this.own = 0; this.fx.goal(up, d[27]); }
    this.over = !!(d[26] & 1);
    if (this.own > 0 || t < this.kt) return;
    const px = b.position.x, py = b.position.y, pz = b.position.z;
    this.put(d, age);
    this.err.set(b.position.x - px, b.position.y - py, b.position.z - pz);
    if (this.err.length() > 9) this.err.set(0, 0, 0); else b.position.set(px, py, pz);
  }

  // קובע את הכדור לפי מצב שהתקבל, עם השלמה קדימה של זמן הרשת
  put(d, age) {
    const b = this.b, P = this.P;
    const x = clamp(d[16] + d[19] * age, -P.W / 2 + BALL_R, P.W / 2 - BALL_R), z = clamp(d[18] + d[21] * age, -P.L / 2 - P.GD + BALL_R, P.L / 2 + P.GD - BALL_R);
    b.position.set(x, Math.max(BALL_R, d[17] + d[20] * age - 0.5 * GRAV * age * age), z);
    b.velocity.set(d[19], d[17] > BALL_R + 0.3 ? d[20] - GRAV * age : d[20], d[21]);
  }

  clockText() {
    const s = this.ot ? Math.floor(-this.clock) : Math.ceil(Math.max(0, this.clock));
    return `${this.ot ? '+' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  dispose() {
    this.mesh.geometry.dispose(); this.mesh.material.dispose();
    this.ring.geometry.dispose(); this.ring.material.dispose();
  }
}

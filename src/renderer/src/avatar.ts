import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import type { Liveliness, Point } from "../../shared/api";
import {
  type Emotion,
  emotions,
  type Gesture,
  type Motion,
  type Performance,
} from "../../shared/performance";
import {
  createAttention,
  createPetting,
  eyeDegrees,
  type Gaze,
  gazeAt,
  gazeStep,
  headOffsets,
} from "./attention";
import {
  addOffsets,
  dozeOffsets,
  dozeStep,
  emotionSeconds,
  emotionWeight,
  envelope,
  type Facing,
  facingOf,
  gestureOffsets,
  gestureSeconds,
  idleOffsets,
  type PoseBone,
  poseBones,
  smoothstep,
} from "./gesture";
import {
  createIdle,
  type Fidget,
  fidgetPose,
  fidgets,
  gape,
  moodSeconds,
  squint,
  wanderingGaze,
} from "./idle";
import { addFooting, type Leg, type Lower, type LowerPose, poseLower } from "./legs";
import { blinkWeight } from "./motion";
import { armTurns, faceStrength, fingerTurns, motionOffsets, motionSeconds } from "./parts";
import { lowerArms } from "./pose";
import { alongArc, createStance } from "./standing";
import { gestureFooting, motionFooting } from "./steps";

type AvatarRenderer = {
  parse(bytes: ArrayBuffer): Promise<VRM>;
  show(avatar: VRM): void;
  clear(): void;
  perform(performance: Performance): void;
  /** Closes the avatar's eyes until it is told to wake; it opens them to perform. */
  doze(dozing: boolean): void;
  /** Sets how much it moves when nothing happens; not at all until this is called. */
  enliven(liveliness: Liveliness): void;
  /** Notices where the cursor is, or that it has gone. */
  see(point: Point | null): void;
};

/** Room above the avatar's head, as a share of its height, so that raised arms stay in view. */
export const headroom = 0.25;
/** At most 30 frames a second while little happens; a display does not hit the time exactly. */
const calmFrameMs = 1000 / 30 - 3;
/** How long a new pose takes to replace the one that it interrupts. */
const leaveSeconds = 0.35;
/** Room below the feet, as a share of the window's height. A foot that steps forward needs it. */
const footRoom = 0.045;

type Rest = {
  bones: Map<PoseBone, { node: THREE.Object3D; rest: THREE.Quaternion }>;
  /** Absent when the avatar lacks a part of its legs. */
  lower: Lower | undefined;
  /** The highest point of the avatar. */
  top: number;
};

export function createAvatarRenderer(canvas: HTMLCanvasElement): AvatarRenderer {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1000);

  scene.add(new THREE.AmbientLight(0xffffff, 1.2));

  const keyLight = new THREE.DirectionalLight(0xffffff, 2);
  keyLight.position.set(1, 1.5, 2);
  scene.add(keyLight);

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const gl = renderer.getContext();
  const pixel = new Uint8Array(4);
  const timer = new THREE.Timer();

  let vrm: VRM | undefined;
  let rest: Rest | undefined;
  let facing: Facing = facingOf("1");
  let gesture: { what: Gesture | Motion; seconds: number; start: number } | undefined;
  let emotion: { name: Emotion; strength: number; start: number } | undefined;
  /** What it does by itself. */
  let fidget: { what: Fidget; side: 1 | -1; start: number } | undefined;
  const stance = createStance();
  const idle = createIdle();
  let liveliness: Liveliness = "still";
  /** The last moment needed calm. */
  let quiet = false;
  /** The pose when something new began, which the new one grows out of. */
  let left:
    | { turns: Map<PoseBone, THREE.Quaternion>; hips: THREE.Vector3; start: number }
    | undefined;
  let drawnAt = Number.NEGATIVE_INFINITY;
  let pointerMovedAt = Number.NEGATIVE_INFINITY;
  let dozing = false;
  /** From awake (0) to asleep (1). */
  let dozed = 0;
  const ahead: Gaze = { yaw: 0, pitch: 0 };
  let gaze = ahead;
  const attention = createAttention();
  const petting = createPetting();
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const corner = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const euler = new THREE.Euler();
  let hit = false;
  let needsReCheck = false;
  let pointer: { x: number; y: number } | undefined;
  let dragPointerId: number | undefined;

  function resize(): void {
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    // Setting the size clears the canvas; without this the avatar flickers while it is resized.
    renderer.render(scene, camera);
    needsReCheck = true;
  }

  resize();
  window.addEventListener("resize", resize);

  function disposeCurrent(): void {
    if (!vrm) {
      return;
    }

    scene.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
    vrm = undefined;
    rest = undefined;
    gesture = undefined;
    fidget = undefined;
    left = undefined;
    stance.reset();
    emotion = undefined;
    gaze = ahead;
  }

  /** Measures the legs, before anything has moved them. */
  function legsOf(avatar: VRM): Lower | undefined {
    const placeOf = (name: Parameters<typeof avatar.humanoid.getNormalizedBoneNode>[0]) =>
      avatar.humanoid.getNormalizedBoneNode(name)?.position.clone();
    const hips = placeOf("hips");

    function legOf(side: "left" | "right"): Leg | undefined {
      const hip = placeOf(`${side}UpperLeg`);
      const knee = placeOf(`${side}LowerLeg`);
      const ankle = placeOf(`${side}Foot`);

      if (!hip || !knee || !ankle) {
        return undefined;
      }

      const shin = ankle.length();
      // Where the toes usually are, for an avatar that has no bones for them.
      const usual = new THREE.Vector3(
        0,
        -0.15 * shin,
        0.3 * shin * facingOf(avatar.meta.metaVersion).forward,
      );

      return { hip, knee, ankle, toes: placeOf(`${side}Toes`) ?? usual };
    }

    const [leftLeg, rightLeg] = [legOf("left"), legOf("right")];

    return hips && leftLeg && rightLeg
      ? { hips, legs: { left: leftLeg, right: rightLeg } }
      : undefined;
  }

  function remember(avatar: VRM): Rest {
    const bones = new Map<PoseBone, { node: THREE.Object3D; rest: THREE.Quaternion }>();

    for (const bone of poseBones) {
      const node = avatar.humanoid.getNormalizedBoneNode(bone);

      if (node) {
        bones.set(bone, { node, rest: node.quaternion.clone() });
      }
    }

    return {
      bones,
      lower: legsOf(avatar),
      top: new THREE.Box3().setFromObject(avatar.scene).max.y,
    };
  }

  function placeLower(bones: Rest["bones"], { hips, legs }: LowerPose): void {
    const node = bones.get("hips")?.node;
    node?.position.copy(hips.position);
    node?.quaternion.copy(hips.turn);
    bones.get("leftUpperLeg")?.node.quaternion.copy(legs.left.upper);
    bones.get("leftLowerLeg")?.node.quaternion.copy(legs.left.lower);
    bones.get("leftFoot")?.node.quaternion.copy(legs.left.foot);
    bones.get("rightUpperLeg")?.node.quaternion.copy(legs.right.upper);
    bones.get("rightLowerLeg")?.node.quaternion.copy(legs.right.lower);
    bones.get("rightFoot")?.node.quaternion.copy(legs.right.foot);
  }

  /** Remembers the present pose, so that what begins now does not make the avatar jump. */
  function leave(now: number): void {
    const hips = rest?.bones.get("hips")?.node;

    if (!rest || !hips) {
      return;
    }

    left = {
      turns: new Map([...rest.bones].map(([bone, { node }]) => [bone, node.quaternion.clone()])),
      hips: hips.position.clone(),
      start: now,
    };
  }

  function growOutOfLeft(bones: Rest["bones"], seconds: number): void {
    if (!left) {
      return;
    }

    const share = smoothstep((seconds - left.start) / leaveSeconds);

    if (share >= 1) {
      left = undefined;
      return;
    }

    for (const [bone, { node }] of bones) {
      node.quaternion.slerp(left.turns.get(bone)!, 1 - share);
    }

    bones.get("hips")?.node.position.lerp(left.hips, 1 - share);
  }

  function pose(avatar: VRM, seconds: number): void {
    if (!rest) {
      return;
    }

    let offsets = addOffsets(idleOffsets(seconds, facing), dozeOffsets(dozed, facing));

    offsets = addOffsets(offsets, headOffsets(gaze, Boolean(avatar.lookAt), facing));

    const standing = stance.at(facing, seconds);
    let { footing } = standing;
    const armsAt: Partial<Record<PoseBone, THREE.Quaternion>> = { ...standing.arms };
    /** Leads an arm away from how it is held while the avatar stands. */
    const lead = (bone: keyof typeof standing.arms, to: THREE.Quaternion, weight: number) => {
      armsAt[bone] = alongArc(standing.arms[bone], standing.by[bone], to, to, weight);
    };
    const armBones = Object.keys(standing.arms) as (keyof typeof standing.arms)[];
    offsets = addOffsets(offsets, standing.offsets);

    if (fidget) {
      const added = fidgetPose(fidget.what, seconds - fidget.start, fidget.side, facing);
      offsets = addOffsets(offsets, added.offsets);
      footing = addFooting(footing, added.footing);

      for (const bone of armBones) {
        const to = added.arms.turns[bone];

        if (to) {
          lead(bone, to, added.arms.weight);
        }
      }
    }

    if (avatar.lookAt) {
      const eyes = eyeDegrees(gaze);
      avatar.lookAt.yaw = eyes.yaw;
      avatar.lookAt.pitch = eyes.pitch;
    }

    let fingers = fingerTurns(undefined, 0, facing);

    if (gesture) {
      const { what, start } = gesture;
      const t = seconds - start;

      if (typeof what === "string") {
        const added = gestureOffsets(what, t, facing);
        offsets = addOffsets(offsets, added);
        footing = addFooting(footing, gestureFooting(what, t));

        for (const bone of armBones) {
          const hanging = rest.bones.get(bone)?.rest;

          // These turns are made for an arm that hangs.
          if (added.turns[bone] && hanging) {
            lead(bone, hanging, envelope(t, gestureSeconds[what]));
          }
        }
      } else {
        offsets = addOffsets(offsets, motionOffsets(what, t, facing));
        footing = addFooting(footing, motionFooting(what, t));
        fingers = fingerTurns(what, t, facing);
        const arms = armTurns(what, t, facing);

        for (const bone of armBones) {
          const to = arms.turns[bone];

          if (to) {
            lead(bone, to, arms.weight);
          }
        }
      }
    }

    for (const [bone, { node, rest: restQuaternion }] of rest.bones) {
      const t = offsets.turns[bone];
      node.quaternion.copy(armsAt[bone] ?? restQuaternion);

      if (t) {
        node.quaternion.multiply(turn.setFromEuler(euler.set(t[0], t[1], t[2])));
      }
    }

    for (const [bone, turns] of fingers) {
      avatar.humanoid.getNormalizedBoneNode(bone)?.rotation.set(...turns);
    }

    if (rest.lower) {
      placeLower(rest.bones, poseLower(rest.lower, footing, facing));
    }

    growOutOfLeft(rest.bones, seconds);

    const expressionManager = avatar.expressionManager;

    if (expressionManager) {
      for (const name of emotions) {
        if (name === "neutral" || !expressionManager.getExpression(name)) {
          continue;
        }

        const weight =
          emotion && emotion.name === name
            ? Math.min(emotionWeight(name, seconds - emotion.start) * emotion.strength, 1)
            : 0;
        expressionManager.setValue(name, weight);
      }
    }
  }

  /** Where something in the scene is in the window. */
  function onScreen(place: THREE.Vector3): Point {
    const bounds = canvas.getBoundingClientRect();
    const { x, y } = place.project(camera);

    return {
      x: bounds.left + ((x + 1) / 2) * bounds.width,
      y: bounds.top + ((1 - y) / 2) * bounds.height,
    };
  }

  /** The middle of the head in the window, and its height there. */
  function headOf(avatar: VRM): (Point & { height: number }) | undefined {
    const head = avatar.humanoid.getNormalizedBoneNode("head");

    if (!head || !rest) {
      return undefined;
    }

    // The bone is where the head sits on the neck.
    const neck = onScreen(head.getWorldPosition(corner));
    head.getWorldPosition(corner).y = rest.top;
    const height = neck.y - onScreen(corner).y;

    return { x: neck.x, y: neck.y - height / 2, height };
  }

  function isOnHead({ x, y }: Point): boolean {
    const head = vrm && headOf(vrm);

    return (
      head !== undefined &&
      Math.abs(x - head.x) < head.height &&
      Math.abs(y - head.y) < head.height * 0.7
    );
  }

  const isPerforming = (seconds: number) =>
    emotion !== undefined && seconds - emotion.start < emotionSeconds;

  /** Turns the eyes and the head a little further toward what the avatar looks at. */
  function lookAround(avatar: VRM, seconds: number, delta: number): void {
    const target = dozing || calm.matches ? undefined : attention.target(seconds);
    const head = target && headOf(avatar);
    const wandering = fidget && wanderingGaze(fidget.what, seconds - fidget.start, fidget.side);
    const goal =
      target && head ? gazeAt(target, head, window.innerHeight * 0.8) : (wandering ?? ahead);
    gaze = gazeStep(gaze, goal, delta);
  }

  const isFidgeting = (seconds: number) =>
    fidget !== undefined && seconds - fidget.start < fidgets[fidget.what].seconds;

  /** Lets the avatar move by itself when it has nothing else to do. */
  function idleAround(seconds: number): void {
    const feels = emotion && seconds - emotion.start < moodSeconds ? emotion.name : "neutral";
    const next = idle.next(seconds, {
      liveliness:
        dozing || calm.matches ? "still" : quiet && liveliness !== "still" ? "quiet" : liveliness,
      emotion: feels,
      hour: new Date().getHours(),
      busy:
        isPerforming(seconds) ||
        isFidgeting(seconds) ||
        dragPointerId !== undefined ||
        // It should not slip away from under a hand that is about to click.
        (hit && seconds - pointerMovedAt < 3) ||
        attention.target(seconds) !== undefined,
    });

    if (next?.move === "stance") {
      const calmly = quiet || liveliness === "quiet";
      stance.move({ wanted: "any", emotion: feels, quiet: calmly }, facing, seconds);
    } else if (next) {
      fidget = { what: next.move, side: next.side, start: seconds };
    }
  }

  function frameAvatar(avatar: VRM): void {
    avatar.scene.updateMatrixWorld(true);

    const bounds = new THREE.Box3().setFromObject(avatar.scene);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());

    if (!Number.isFinite(size.y) || size.y <= 0) {
      throw new Error("The avatar has no visible height");
    }

    // The view holds the avatar, the headroom above it, and a small margin under the feet.
    const viewHeight = (size.y * (1 + headroom)) / (1 - 2 * footRoom);
    const target = new THREE.Vector3(
      center.x,
      bounds.min.y - viewHeight * footRoom + viewHeight / 2,
      center.z,
    );
    const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
    const distance = viewHeight / (2 * Math.tan(halfFov));

    camera.near = distance / 100;
    camera.far = distance * 100;
    camera.position.set(target.x, target.y, target.z + distance);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
  }

  function isPointerOverAvatar(): boolean {
    if (!vrm || !pointer) {
      return false;
    }

    const bounds = canvas.getBoundingClientRect();
    const scaleX = gl.drawingBufferWidth / bounds.width;
    const scaleY = gl.drawingBufferHeight / bounds.height;
    const x = Math.floor((pointer.x - bounds.left) * scaleX);
    const y = gl.drawingBufferHeight - Math.floor((pointer.y - bounds.top) * scaleY) - 1;

    if (x < 0 || y < 0 || x >= gl.drawingBufferWidth || y >= gl.drawingBufferHeight) {
      return false;
    }

    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

    return pixel[3]! > 0;
  }

  function updateHit(): void {
    if (!needsReCheck) {
      return;
    }

    if (gl.isContextLost()) {
      return;
    }

    needsReCheck = false;

    if (dragPointerId !== undefined) {
      return;
    }

    const over = isPointerOverAvatar();

    if (over === hit) {
      return;
    }

    hit = over;
    window.seien.setHit(over);
  }

  function rememberPointer(event: PointerEvent): void {
    pointer = { x: event.clientX, y: event.clientY };
    pointerMovedAt = timer.getElapsed();
    needsReCheck = true;
  }

  canvas.addEventListener("pointerdown", (event) => {
    rememberPointer(event);

    if (event.button !== 0 || !hit || dragPointerId !== undefined) {
      return;
    }

    dragPointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    window.seien.dragStart();
  });

  canvas.addEventListener("pointermove", (event) => {
    rememberPointer(event);

    if (event.pointerId !== dragPointerId) {
      const at = { x: event.clientX, y: event.clientY };
      const now = timer.getElapsed();
      const still = !dozing && !isPerforming(now);

      if (
        petting.move(
          { x: at.x, onHead: still && hit && isOnHead(at), pressed: event.buttons !== 0 },
          now,
        )
      ) {
        window.seien.petted();
      }

      return;
    }

    window.seien.dragMove();
  });

  function endDrag(event: PointerEvent): void {
    if (event.pointerId !== dragPointerId) {
      return;
    }

    dragPointerId = undefined;
    window.seien.dragEnd(event.type === "pointerup");
    needsReCheck = true;
  }

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);

  /** How far the wheel was turned since the last step, in pixels; a notch of a mouse is about 100. */
  let turned = 0;

  canvas.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) {
        return;
      }

      // Ctrl and the wheel would zoom the page.
      event.preventDefault();

      if (!hit) {
        return;
      }

      turned -= event.deltaY;
      const steps = Math.trunc(turned / 50);
      turned -= steps * 50;

      if (steps !== 0) {
        window.seien.resizeBy(steps);
      }
    },
    { passive: false },
  );

  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();

    if (hit && dragPointerId === undefined) {
      window.seien.openMenu();
    }
  });

  canvas.addEventListener("pointerleave", () => {
    if (dragPointerId !== undefined) {
      return;
    }

    pointer = undefined;
    needsReCheck = true;
  });

  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();

    if (dragPointerId !== undefined) {
      dragPointerId = undefined;
      window.seien.dragEnd(false);
      needsReCheck = true;
    }

    hit = false;
    window.seien.setHit(false);
  });

  canvas.addEventListener("webglcontextrestored", () => {
    needsReCheck = true;
  });

  /** Whether nothing moves that would look rough at half the frames. */
  function isCalm(): boolean {
    const now = timer.getElapsed();

    return (
      !needsReCheck &&
      !left &&
      dragPointerId === undefined &&
      !stance.isMoving(now) &&
      !(gesture && now - gesture.start < gesture.seconds)
    );
  }

  function frame(timestamp: number): void {
    // Most of the day the avatar only breathes, which is no reason to keep the GPU busy.
    if (isCalm() && timestamp - drawnAt < calmFrameMs) {
      requestAnimationFrame(frame);
      return;
    }

    drawnAt = timestamp;
    timer.update(timestamp);

    const delta = timer.getDelta();
    const seconds = timer.getElapsed();
    const currentVrm = vrm;

    if (currentVrm) {
      const expressionManager = currentVrm.expressionManager;
      idleAround(seconds);
      dozed = dozeStep(dozed, dozing && !isPerforming(seconds), Math.min(delta, 0.1));
      lookAround(currentVrm, seconds, Math.min(delta, 0.1));

      const closing = fidget ? squint(fidget.what, seconds - fidget.start) : 0;

      if (expressionManager?.getExpression("blink")) {
        expressionManager.setValue("blink", Math.max(blinkWeight(seconds), dozed, closing));
      }

      if (expressionManager?.getExpression("aa")) {
        expressionManager.setValue("aa", fidget ? gape(fidget.what, seconds - fidget.start) : 0);
      }

      pose(currentVrm, seconds);

      // A moving body changes which pixels the pointer is over.
      if (
        (gesture && seconds - gesture.start < gesture.seconds) ||
        isFidgeting(seconds) ||
        stance.isMoving(seconds)
      ) {
        needsReCheck = true;
      }
      currentVrm.update(Math.min(delta, 0.1));
    }

    renderer.render(scene, camera);
    updateHit();
    requestAnimationFrame(frame);
  }

  window.seien.setHit(false);
  requestAnimationFrame(frame);

  return {
    async parse(bytes) {
      const gltf = await loader.parseAsync(bytes, "");
      const parsed = gltf.userData.vrm as VRM | undefined;

      if (!(parsed instanceof VRM)) {
        VRMUtils.deepDispose(gltf.scene);
        throw new Error("The file does not contain a VRM avatar");
      }

      return parsed;
    },

    show(avatar) {
      disposeCurrent();
      VRMUtils.rotateVRM0(avatar);
      lowerArms(avatar);

      try {
        frameAvatar(avatar);
      } catch (error) {
        VRMUtils.deepDispose(avatar.scene);
        throw error;
      }

      vrm = avatar;
      rest = remember(avatar);
      facing = facingOf(avatar.meta.metaVersion);
      scene.add(avatar.scene);
      needsReCheck = true;
    },

    perform(performance) {
      const now = timer.getElapsed();
      leave(now);
      fidget = undefined;
      idle.wait(now);

      if (performance.stance) {
        quiet = performance.quiet === true;
        stance.move(
          { wanted: performance.stance, emotion: performance.emotion, quiet },
          facing,
          now,
        );
      }

      const motion = "motion" in performance ? performance.motion : undefined;
      const what = "motion" in performance ? performance.motion : performance.gesture;
      gesture = {
        what,
        seconds: typeof what === "string" ? gestureSeconds[what] : motionSeconds(what),
        start: now,
      };
      emotion = {
        name: performance.emotion,
        strength: motion ? faceStrength(motion) : 1,
        start: now,
      };
      needsReCheck = true;
    },

    doze(value) {
      if (value && !dozing && vrm) {
        leave(timer.getElapsed());
        fidget = undefined;
        stance.move(
          { wanted: "front", emotion: "relaxed", quiet: true },
          facing,
          timer.getElapsed(),
        );
      }

      dozing = value;
    },

    enliven(value) {
      liveliness = value;
    },

    see(point) {
      attention.see(point, timer.getElapsed());
    },

    clear() {
      disposeCurrent();
      needsReCheck = true;
    },
  };
}

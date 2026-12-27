
/*
  CHATGPT TAG VR
  Gorilla-style WebXR locomotion
  A-Frame 1.7.0 compatible

  Features:
  - Two-hand movement
  - Swept hand collision approximation
  - Surface gripping
  - Wall and floor pushing
  - Momentum and launch
  - Gravity and ground detection
  - Maximum arm length and speed
  - World-space positioning
*/

if (!window.AFRAME) {
  console.error("Gorilla Locomotion: Load A-Frame before locomotion.js.");
} else {

AFRAME.registerComponent("gorilla-locomotion", {

  schema: {
    head: { type: "selector", default: "#head" },
    leftHand: { type: "selector", default: "#leftHand" },
    rightHand: { type: "selector", default: "#rightHand" },

    leftVisual: { type: "selector", default: null },
    rightVisual: { type: "selector", default: null },

    surfaceSelector: {
      type: "string",
      default: ".climbable"
    },

    handRadius: { default: 0.09 },
    maxArmLength: { default: 1.25 },

    pushMultiplier: { default: 1.15 },
    maxSpeed: { default: 9 },
    gravity: { default: 9.8 },

    releaseDistance: { default: 0.20 },
    launchThreshold: { default: 0.45 },

    groundProbeDistance: { default: 0.22 },
    groundProbeStart: { default: 0.25 },
    groundOffset: { default: 0.02 },
    maxGroundPenetration: { default: 0.18 },

    damping: { default: 0.97 }
  },

  init: function () {

    this.velocity = new THREE.Vector3();

    this.down = new THREE.Vector3(0, -1, 0);
    this.up = new THREE.Vector3(0, 1, 0);

    this.raycaster = new THREE.Raycaster();

    this.surfaceRoots = [];

    this.refreshTimer = 0;
    this.inVR = false;
    this.warnedMissing = false;

    this.hadHandContact = false;

    this.left = this.createHandState();
    this.right = this.createHandState();

    this.refreshSurfaces();

    console.log("Gorilla Locomotion loaded.");
  },

  createHandState: function () {
    return {
      initialized: false,
      anchored: false,

      lastTarget: new THREE.Vector3(),
      anchor: new THREE.Vector3(),
      normal: new THREE.Vector3(0, 1, 0),

      visualPosition: new THREE.Vector3()
    };
  },

  tick: function (time, delta) {

    const scene = this.el.sceneEl;

    if (!scene || !scene.is("vr-mode")) {
      this.inVR = false;
      return;
    }

    const d = this.data;

    if (!d.head || !d.leftHand || !d.rightHand) {
      if (!this.warnedMissing) {
        console.error(
          "Gorilla Locomotion: Missing head or controller entity. " +
          "Check #head, #leftHand and #rightHand."
        );
        this.warnedMissing = true;
      }
      return;
    }

    this.warnedMissing = false;

    const dt = Math.min(Math.max(delta / 1000, 0.001), 0.04);

    // Reset tracking when entering VR.
    if (!this.inVR) {
      this.inVR = true;
      this.resetTracking();
      return;
    }

    // Refresh climbable objects periodically.
    this.refreshTimer += dt;

    if (this.refreshTimer >= 1) {
      this.refreshTimer = 0;
      this.refreshSurfaces();
    }

    if (this.surfaceRoots.length === 0) {
      return;
    }

    const headPosition = this.getWorldPosition(d.head);

    const leftTarget = this.getWorldPosition(d.leftHand);
    const rightTarget = this.getWorldPosition(d.rightHand);

    if (!headPosition || !leftTarget || !rightTarget) return;

    // Prevent arms from reaching impossibly far.
    this.limitArm(leftTarget, headPosition);
    this.limitArm(rightTarget, headPosition);

    // Process both hands.
    const leftResult = this.processHand(this.left, leftTarget);
    const rightResult = this.processHand(this.right, rightTarget);

    const activeHands =
      (leftResult.active ? 1 : 0) +
      (rightResult.active ? 1 : 0);

    // Combine corrections from both hands.
    const bodyMove = new THREE.Vector3();
    let correctionCount = 0;

    if (leftResult.correction.lengthSq() > 0.000001) {
      bodyMove.add(leftResult.correction);
      correctionCount++;
    }

    if (rightResult.correction.lengthSq() > 0.000001) {
      bodyMove.add(rightResult.correction);
      correctionCount++;
    }

    if (correctionCount > 0) {
      bodyMove.divideScalar(correctionCount);
    }

    // Check if the player's feet are supported by the floor.
    const ground = this.checkGround();

    const handGroundSupport =
      (this.left.anchored && this.left.normal.y > 0.55) ||
      (this.right.anchored && this.right.normal.y > 0.55);

    const hasGroundSupport =
      ground.grounded || handGroundSupport;

    // Work out velocity from hand movement.
    if (activeHands > 0) {

      if (bodyMove.lengthSq() > 0.000001) {

        const pushVelocity = bodyMove
          .clone()
          .multiplyScalar(d.pushMultiplier / dt);

        this.velocity.lerp(pushVelocity, 0.35);

      } else {

        // Prevent stale movement from launching the player.
        this.velocity.multiplyScalar(Math.exp(-7 * dt));

      }

      // Gravity still works while gripping vertical walls.
      if (hasGroundSupport) {
        if (this.velocity.y < 0) {
          this.velocity.y = 0;
        }
      } else {
        this.velocity.y -= d.gravity * dt;
        bodyMove.y += this.velocity.y * dt;
      }

    } else {

      // Release both hands and continue moving using momentum.
      if (
        this.hadHandContact &&
        this.velocity.length() < d.launchThreshold
      ) {
        this.velocity.set(0, 0, 0);
      }

      if (ground.grounded) {

        if (this.velocity.y < 0) {
          this.velocity.y = 0;
        }

        // Ground friction.
        const friction = Math.exp(-5 * dt);
        this.velocity.x *= friction;
        this.velocity.z *= friction;

      } else {

        this.velocity.y -= d.gravity * dt;

      }

      bodyMove.copy(this.velocity).multiplyScalar(dt);
    }

    // Correct small ground penetrations.
    if (ground.grounded && ground.correction > 0) {
      bodyMove.y += ground.correction;

      if (this.velocity.y < 0) {
        this.velocity.y = 0;
      }
    }

    // Protect against enormous single-frame movement.
    const maximumStep = d.maxSpeed * dt;

    if (bodyMove.length() > maximumStep) {
      bodyMove.setLength(maximumStep);
    }

    // Speed limit.
    if (this.velocity.length() > d.maxSpeed) {
      this.velocity.setLength(d.maxSpeed);
    }

    // Move the entire player rig in world space.
    this.moveRigWorld(bodyMove);

    // The controller world positions also moved with the rig.
    // Update tracking so movement is not counted twice next frame.
    this.left.lastTarget.copy(leftTarget).add(bodyMove);
    this.right.lastTarget.copy(rightTarget).add(bodyMove);

    this.hadHandContact = activeHands > 0;

    // Update hand visuals.
    this.updateVisual(
      d.leftVisual,
      this.left,
      leftTarget.clone().add(bodyMove)
    );

    this.updateVisual(
      d.rightVisual,
      this.right,
      rightTarget.clone().add(bodyMove)
    );
  },

  resetTracking: function () {

    const d = this.data;

    const left = this.getWorldPosition(d.leftHand);
    const right = this.getWorldPosition(d.rightHand);

    if (left) {
      this.left.lastTarget.copy(left);
      this.left.anchored = false;
      this.left.initialized = true;
    }

    if (right) {
      this.right.lastTarget.copy(right);
      this.right.anchored = false;
      this.right.initialized = true;
    }

    this.velocity.set(0, 0, 0);
    this.hadHandContact = false;
  },

  getWorldPosition: function (entity) {

    if (!entity || !entity.object3D) return null;

    const position = new THREE.Vector3();

    entity.object3D.getWorldPosition(position);

    return position;
  },

  limitArm: function (hand, head) {

    const difference = hand.clone().sub(head);
    const distance = difference.length();

    if (distance > this.data.maxArmLength) {

      difference.setLength(this.data.maxArmLength);

      hand.copy(head).add(difference);
    }
  },

  refreshSurfaces: function () {

    this.surfaceRoots = [];

    const scene = this.el.sceneEl;

    if (!scene) return;

    const elements = scene.querySelectorAll(
      this.data.surfaceSelector
    );

    const seen = new Set();

    elements.forEach(element => {

      if (!element.object3D) return;
      if (element === this.el || this.el.contains(element)) return;
      if (seen.has(element.object3D)) return;

      seen.add(element.object3D);
      this.surfaceRoots.push(element.object3D);

    });

    if (this.surfaceRoots.length === 0) {
      console.warn(
        "Gorilla Locomotion: No climbable surfaces found. " +
        "Add class='climbable' to floors and walls."
      );
    }
  },

  findRayHit: function (origin, direction, distance) {

    if (this.surfaceRoots.length === 0) return null;

    this.raycaster.set(origin, direction);
    this.raycaster.near = 0;
    this.raycaster.far = distance;

    const hits = this.raycaster.intersectObjects(
      this.surfaceRoots,
      true
    );

    for (const hit of hits) {

      if (!hit.object.visible || !hit.face) continue;

      const normal = hit.face.normal.clone();

      normal.transformDirection(hit.object.matrixWorld);
      normal.normalize();

      // Make sure the normal points toward the hand.
      if (normal.dot(direction) > 0) {
        normal.negate();
      }

      return {
        point: hit.point.clone(),
        normal: normal,
        distance: hit.distance
      };
    }

    return null;
  },

  // Approximate a sphere cast with several parallel rays.
  // This helps stop hands passing through thin walls.
  findSphereHit: function (start, end) {

    const movement = end.clone().sub(start);
    const distance = movement.length();

    if (distance < 0.0001) return null;

    const direction = movement.clone().normalize();

    const reference = Math.abs(direction.y) > 0.9
      ? new THREE.Vector3(1, 0, 0)
      : new THREE.Vector3(0, 1, 0);

    const tangent = new THREE.Vector3()
      .crossVectors(direction, reference)
      .normalize();

    const bitangent = new THREE.Vector3()
      .crossVectors(direction, tangent)
      .normalize();

    const r = this.data.handRadius * 0.70;

    const offsets = [
      new THREE.Vector3(),
      tangent.clone().multiplyScalar(r),
      tangent.clone().multiplyScalar(-r),
      bitangent.clone().multiplyScalar(r),
      bitangent.clone().multiplyScalar(-r),
      tangent.clone().add(bitangent).normalize().multiplyScalar(r),
      tangent.clone().sub(bitangent).normalize().multiplyScalar(r),
      tangent.clone().negate().add(bitangent).normalize().multiplyScalar(r),
      tangent.clone().negate().sub(bitangent).normalize().multiplyScalar(r)
    ];

    let bestHit = null;

    for (const offset of offsets) {

      const rayOrigin = start.clone().add(offset);

      const hit = this.findRayHit(
        rayOrigin,
        direction,
        distance
      );

      if (!hit) continue;

      if (!bestHit || hit.distance < bestHit.distance) {

        const stopPosition = hit.point
          .sub(offset)
          .addScaledVector(
            hit.normal,
            this.data.handRadius + 0.003
          );

        bestHit = {
          position: stopPosition,
          normal: hit.normal.clone(),
          distance: hit.distance
        };
      }
    }

    return bestHit;
  },

  processHand: function (state, target) {

    const correction = new THREE.Vector3();

    if (!state.initialized) {
      state.lastTarget.copy(target);
      state.initialized = true;

      return {
        active: false,
        correction: correction
      };
    }

    if (state.anchored) {

      const fromAnchor = target.clone().sub(state.anchor);
      const normalDistance = fromAnchor.dot(state.normal);

      // Let go when the controller moves sufficiently away.
      if (normalDistance > this.data.releaseDistance) {

        state.anchored = false;

        return {
          active: false,
          correction: correction
        };
      }

      // Allow the hand to slide along a surface.
      const tangentMovement = fromAnchor
        .clone()
        .addScaledVector(state.normal, -normalDistance);

      if (tangentMovement.length() > 0.015) {

        const candidate = state.anchor
          .clone()
          .add(tangentMovement);

        const probeStart = candidate.clone().addScaledVector(
          state.normal,
          this.data.handRadius + 0.035
        );

        const hit = this.findRayHit(
          probeStart,
          state.normal.clone().negate(),
          this.data.handRadius * 2 + 0.07
        );

        if (hit && hit.normal.dot(state.normal) > 0.35) {

          state.anchor.copy(hit.point).addScaledVector(
            hit.normal,
            this.data.handRadius + 0.003
          );

          state.normal.copy(hit.normal);

        } else if (tangentMovement.length() > 0.12) {

          state.anchored = false;

          return {
            active: false,
            correction: correction
          };
        }
      }

      // Push the player away if the tracked hand penetrates
      // the surface plane.
      const newDifference = target.clone().sub(state.anchor);
      const penetration = newDifference.dot(state.normal);

      if (penetration < -0.002) {

        correction.copy(state.normal)
          .multiplyScalar(-penetration);
      }

      return {
        active: true,
        correction: correction
      };
    }

    // Not gripping: check for a new surface collision.
    const hit = this.findSphereHit(
      state.lastTarget,
      target
    );

    if (hit) {

      state.anchored = true;

      state.anchor.copy(hit.position);
      state.normal.copy(hit.normal);

      correction.copy(hit.position).sub(target);

      return {
        active: true,
        correction: correction
      };
    }

    return {
      active: false,
      correction: correction
    };
  },

  checkGround: function () {

    const root = this.el.object3D;
    const rootPosition = new THREE.Vector3();

    root.getWorldPosition(rootPosition);

    const probeOrigin = rootPosition.clone();
    probeOrigin.y += this.data.groundProbeStart;

    const maximumDistance =
      this.data.groundProbeStart +
      this.data.groundProbeDistance +
      this.data.maxGroundPenetration;

    const hit = this.findRayHit(
      probeOrigin,
      this.down,
      maximumDistance
    );

    if (!hit || hit.normal.y < 0.55) {
      return {
        grounded: false,
        correction: 0
      };
    }

    const floorHeight = hit.point.y + this.data.groundOffset;
    const gap = rootPosition.y - floorHeight;

    const grounded =
      gap <= this.data.groundProbeDistance &&
      gap >= -this.data.maxGroundPenetration &&
      this.velocity.y <= 0.5;

    return {
      grounded: grounded,
      correction: grounded ? Math.max(0, -gap) : 0
    };
  },

  moveRigWorld: function (worldDelta) {

    if (worldDelta.lengthSq() < 0.0000001) return;

    const object = this.el.object3D;
    const parent = object.parent;

    if (parent) {

      parent.updateMatrixWorld(true);

      const origin = new THREE.Vector3()
        .setFromMatrixPosition(parent.matrixWorld);

      const end = origin.clone().add(worldDelta);

      parent.worldToLocal(origin);
      parent.worldToLocal(end);

      object.position.add(end.sub(origin));

    } else {

      object.position.add(worldDelta);

    }

    object.updateMatrixWorld(true);
  },

  updateVisual: function (visual, state, trackedPosition) {

    if (!visual || !visual.object3D) return;

    const worldPosition = state.anchored
      ? state.anchor.clone()
      : trackedPosition.clone();

    const object = visual.object3D;
    const parent = object.parent;

    if (parent) {

      parent.updateMatrixWorld(true);
      parent.worldToLocal(worldPosition);

    }

    object.position.copy(worldPosition);
  },

  remove: function () {
    this.velocity.set(0, 0, 0);
    this.surfaceRoots = [];
  }

});

}

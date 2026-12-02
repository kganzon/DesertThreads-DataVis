
/*
  ENVIRONMENTAL PARTICLES
  p5.js 1.11.3 + ml5.js 1.3.1

  CSV columns:
  TempF, Hum, eCO2, TVOC

  Temperature is ALREADY Fahrenheit.

  BodyPose:
    Body movement and collision momentum.

  BodySegmentation:
    Accurate visitor silhouette.
    Particle collision and visual occlusion.

  Particle behavior:
    Temperature = kinetic speed.
    Humidity = clustering and adhesion.
    eCO2 = green particle density.
    TVOC = blue particle density.
*/

const FILES = {
  Fields: "data/Fields.csv",
  NormalOutside: "data/NormalOutside.csv",
  Walk2Field: "data/Walk2Field.csv"
};

const MAX_PARTICLES = 360;
const FRAME_MS = 1000 / 60;
const ROW_MS = 800;

const OCCLUSION = {
  enabled: true,
  threshold: 110,
  edgeSoftness: 35,
  collisionAlpha: 100,
  fallback: true,
  maxAge: 1500
};

// ---------------------------------------------
// GLOBAL VARIABLES
// ---------------------------------------------

let datasets = {};
let selected = "Fields";
let particles = [];

let camera = null;
let cameraReady = false;
let cameraFailed = false;

let poseModel = null;
let poses = [];
let poseLoading = false;
let poseStarted = false;
let lastPoseTime = 0;

let segmentModel = null;
let segmentLoading = false;
let segmentStarted = false;
let segmentResults = [];
let lastSegmentTime = 0;
let segmentFrameVersion = 0;
let processedSegmentVersion = -1;

let bodyPoints = [];
let previousLandmarks = new Map();

let trailLayer = null;
let maskLayer = null;
let maskedTrails = null;

let bodyMaskActive = false;
let bodyMaskPixels = null;
let segmentationCanvas = null;
let segmentationContext = null;

let playing = true;
let rowPosition = 0;
let launched = false;
let canvas;

let lastMouse = {
  x: -1000,
  y: -1000
};

const $ = id => document.getElementById(id);

const clamp = (v, a, b) =>
  Math.max(a, Math.min(b, v));

const mix = (a, b, t) =>
  a + (b - a) * t;

const norm = (v, a, b) =>
  clamp((v - a) / (b - a), 0, 1);

const settings = id =>
  $(id)?.checked ?? false;

function setStatus(message) {
  if ($("status")) {
    $("status").textContent = message;
  }
}

// ---------------------------------------------
// CSV DATA
// ---------------------------------------------

function parseCSV(text) {
  const lines = text.trim()
    .split(/\r?\n/)
    .filter(Boolean);

  const headers = lines.shift()
    .replace(/^\uFEFF/, "")
    .split(",")
    .map(s => s.trim());

  return lines.map(line => {
    const values = line.split(",");
    const row = {};

    headers.forEach((header, i) => {
      row[header] = Number(values[i]);
    });

    return row;

  }).filter(row =>
    ["TempF", "Hum", "eCO2", "TVOC"]
      .every(key => Number.isFinite(row[key]))
  );
}

async function loadData() {
  try {
    for (const [name, path] of Object.entries(FILES)) {
      const response = await fetch(path);

      if (!response.ok) {
        throw Error(`${path}: HTTP ${response.status}`);
      }

      datasets[name] = parseCSV(
        await response.text()
      );

      if (!datasets[name].length) {
        throw Error(`No valid readings: ${path}`);
      }
    }

    setStatus("Datasets loaded.");
    updateTimeline();

  } catch (error) {
    console.error(error);
    setStatus(`CSV loading error: ${error.message}`);
  }
}

function currentReading() {
  const rows = datasets[selected];

  if (!rows?.length) {
    return {
      TempF: 75,
      Hum: 45,
      eCO2: 450,
      TVOC: 30
    };
  }

  const a = Math.floor(rowPosition);
  const b = Math.min(rows.length - 1, a + 1);
  const t = rowPosition - a;

  const reading = {};

  for (const key of [
    "TempF", "Hum", "eCO2", "TVOC"
  ]) {
    reading[key] = mix(
      rows[a][key],
      rows[b][key],
      t
    );
  }

  return reading;
}

function updateTimeline() {
  const rows = datasets[selected] || [];

  if ($("timeline")) {
    $("timeline").value = rows.length > 1
      ? 100 * rowPosition / (rows.length - 1)
      : 0;
  }
}

// ---------------------------------------------
// SETUP
// ---------------------------------------------

function setup() {
  canvas = createCanvas(
    windowWidth,
    windowHeight
  );

  canvas.parent("canvas-holder");
  pixelDensity(1);

  initializeLayers();

  for (let i = 0; i < MAX_PARTICLES; i++) {
    particles.push(
      new Particle(
        i % 2 === 0 ? "co2" : "tvoc"
      )
    );
  }

  for (const [id, output, suffix] of [
    ["cameraOpacity", "cameraOpacityValue", "%"],
    ["particleSize", "particleSizeValue", "×"]
  ]) {
    $(id).oninput = () => {
      $(output).textContent =
        (
          id === "particleSize"
            ? Number($(id).value).toFixed(1)
            : $(id).value
        ) + suffix;
    };
  }

  $("dataset").onchange = event => {
    selected = event.target.value;
    rowPosition = 0;
    updateTimeline();
  };

  $("play").onclick = () => {
    playing = !playing;

    $("play").textContent =
      playing ? "Pause" : "Play";
  };

  $("restart").onclick = () => {
    rowPosition = 0;
    updateTimeline();
  };

  $("timeline").oninput = event => {
    const rows = datasets[selected] || [];

    rowPosition =
      Number(event.target.value) / 100 *
      Math.max(0, rows.length - 1);
  };

  $("camera").onchange = () => {
    if (
      settings("camera") ||
      settings("tracking")
    ) {
      startCamera();
    }
  };

  $("tracking").onchange = () => {
    if (settings("tracking")) {
      startCamera();

      if (cameraReady) {
        initPose();
        initSegmentation();
      }

    } else {
      poses = [];
      bodyPoints = [];
      segmentResults = [];
      bodyMaskActive = false;
      bodyMaskPixels = null;
      previousLandmarks.clear();
    }
  };

  
$("launch").onclick = () => {
  launched = true;

  $("launch-screen").hidden = true;

  document.body.classList.add(
    "visualization-active"
  );

  $("menuToggle").hidden = false;

  // Start with the menu closed.
  setMenuOpen(false);

  if (
    settings("camera") ||
    settings("tracking")
  ) {
    startCamera();
  }
};

$("configure").onclick = () => {
  launched = false;

  document.body.classList.remove(
    "visualization-active"
  );

  $("launch-screen").hidden = false;

  setMenuOpen(false);

  $("panel").hidden = true;
  $("menuToggle").hidden = true;
};

// Floating menu button
$("menuToggle").onclick = toggleMenu;


  console.log(
    "ml5 available:",
    typeof ml5 !== "undefined"
  );

  console.log(
    "BodyPose available:",
    typeof ml5 !== "undefined"
      ? typeof ml5.bodyPose
      : "unavailable"
  );

  console.log(
    "BodySegmentation available:",
    typeof ml5 !== "undefined"
      ? typeof ml5.bodySegmentation
      : "unavailable"
  );

  initSettingsPreview();
  loadData();
}

/* Collapsible exhibition menu. Physics and tracking below are unchanged. */
let menuOpen = false;
function setMenuOpen(open) {
  const panel = $("panel"), button = $("menuToggle");
  if (!panel || !button) return;
  menuOpen = Boolean(open);
  panel.hidden = false;
  panel.classList.toggle("menu-open", menuOpen);
  panel.inert = !menuOpen;
  button.textContent = menuOpen ? "×" : "☰";
  button.setAttribute("aria-label", menuOpen ? "Close settings menu" : "Open settings menu");
  button.setAttribute("aria-expanded", String(menuOpen));
}
function toggleMenu() { if (launched) setMenuOpen(!menuOpen); }
async function toggleFullscreen() {
  if (!launched) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) { console.error("Fullscreen unavailable:", error); }
}
function keyPressed() {
  if (!launched) return;
  const active = document.activeElement;
  if (active && (active.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName))) return;
  if (key === "m" || key === "M") { toggleMenu(); return false; }
  if (key === "f" || key === "F") { toggleFullscreen(); return false; }
  if (keyCode === ESCAPE && menuOpen) { setMenuOpen(false); return false; }
}

function initializeLayers() {
  if (trailLayer) trailLayer.remove();
  if (maskLayer) maskLayer.remove();
  if (maskedTrails) maskedTrails.remove();

  trailLayer = createGraphics(width, height);
  maskLayer = createGraphics(width, height);
  maskedTrails = createGraphics(width, height);

  trailLayer.pixelDensity(1);
  maskLayer.pixelDensity(1);
  maskedTrails.pixelDensity(1);

  trailLayer.clear();
  maskLayer.clear();
  maskedTrails.clear();

  bodyMaskActive = false;
  bodyMaskPixels = null;
  processedSegmentVersion = -1;
}

// ---------------------------------------------
// WEBCAM
// ---------------------------------------------

function startCamera() {
  if (cameraFailed) return;

  if (camera) {
    if (cameraReady && settings("tracking")) {
      initPose();
      initSegmentation();
    }

    return;
  }

  try {
    camera = createCapture(VIDEO, () => {
      cameraReady = true;

      setStatus("Webcam connected.");

      if (settings("tracking")) {
        initPose();
        initSegmentation();
      }
    });

    camera.size(640, 480);
    camera.hide();

    camera.elt.addEventListener(
      "error",
      error => {
        cameraFailed = true;
        console.error("Webcam error:", error);

        setStatus("Webcam unavailable.");
      }
    );

  } catch (error) {
    cameraFailed = true;
    console.error(error);

    setStatus("Camera initialization failed.");
  }
}

// ---------------------------------------------
// BODYPOSE
// ---------------------------------------------

function initPose() {
  if (
    !cameraReady ||
    !settings("tracking") ||
    poseLoading ||
    poseStarted
  ) return;

  if (
    typeof ml5 === "undefined" ||
    typeof ml5.bodyPose !== "function"
  ) {
    console.error("BodyPose unavailable.");
    return;
  }

  poseLoading = true;

  try {
    poseModel = ml5.bodyPose(
      "MoveNet",
      {
        maxPoses: 1,
        flipped: false
      },
      () => {
        poseLoading = false;

        try {
          poseModel.detectStart(
            camera,
            results => {
              poses = Array.isArray(results)
                ? results
                : [];

              lastPoseTime = millis();
            }
          );

          poseStarted = true;
          console.log("BodyPose active.");

        } catch (error) {
          console.error(
            "BodyPose detection error:",
            error
          );
        }
      }
    );

  } catch (error) {
    poseLoading = false;

    console.error(
      "BodyPose initialization error:",
      error
    );
  }
}

// ---------------------------------------------
// BODY SEGMENTATION
// ---------------------------------------------

function initSegmentation() {
  if (
    !cameraReady ||
    !settings("tracking") ||
    segmentLoading ||
    segmentStarted
  ) return;

  if (
    typeof ml5 === "undefined" ||
    typeof ml5.bodySegmentation !== "function"
  ) {
    console.error(
      "BodySegmentation unavailable."
    );

    return;
  }

  segmentLoading = true;

  setStatus("Loading BodySegmentation...");

  try {
    segmentModel = ml5.bodySegmentation(
      {
        maskType: "person"
      },
      () => {
        segmentLoading = false;

        console.log(
          "BodySegmentation model loaded."
        );

        try {
          segmentModel.detectStart(
            camera,
            results => {
              segmentResults =
                Array.isArray(results)
                  ? results
                  : results ? [results] : [];

              lastSegmentTime = millis();
              segmentFrameVersion++;
            }
          );

          segmentStarted = true;

          console.log(
            "BodySegmentation detection started."
          );

          setStatus(
            "Body tracking and segmentation active."
          );

        } catch (error) {
          console.error(
            "Segmentation detection error:",
            error
          );
        }
      }
    );

  } catch (error) {
    segmentLoading = false;

    console.error(
      "Segmentation initialization error:",
      error
    );
  }
}

// ---------------------------------------------
// BODY LANDMARK MAPPING
// ---------------------------------------------

function updateBodyPoints(dt) {
  bodyPoints = [];

  if (
    settings("tracking") &&
    cameraReady &&
    millis() - lastPoseTime < 1500 &&
    poses.length
  ) {
    const keys = poses[0].keypoints || [];

    const accepted = [
      "nose",
      "left_shoulder",
      "right_shoulder",
      "left_elbow",
      "right_elbow",
      "left_wrist",
      "right_wrist",
      "left_hip",
      "right_hip",
      "left_knee",
      "right_knee"
    ];

    const currentLandmarks = new Map();

    for (const k of keys) {
      if (
        !accepted.includes(k.name) ||
        (k.confidence ?? k.score ?? 0) < 0.3
      ) continue;

      const x =
        width - k.x / camera.width * width;

      const y =
        k.y / camera.height * height;

      const previous =
        previousLandmarks.get(k.name);

      const point = {
        name: k.name,
        x,
        y,
        r: k.name.includes("wrist") ? 32 : 46,
        vx: previous
          ? clamp(
              (x - previous.x) / dt,
              -30, 30
            )
          : 0,
        vy: previous
          ? clamp(
              (y - previous.y) / dt,
              -30, 30
            )
          : 0
      };

      bodyPoints.push(point);
      currentLandmarks.set(k.name, point);
    }

    previousLandmarks = currentLandmarks;

    const pairs = [
      ["left_shoulder", "left_elbow"],
      ["left_elbow", "left_wrist"],
      ["right_shoulder", "right_elbow"],
      ["right_elbow", "right_wrist"],
      ["left_shoulder", "right_shoulder"],
      ["left_shoulder", "left_hip"],
      ["right_shoulder", "right_hip"],
      ["left_hip", "right_hip"]
    ];

    const landmarks = [...bodyPoints];

    for (const [a, b] of pairs) {
      const p = landmarks.find(
        point => point.name === a
      );

      const q = landmarks.find(
        point => point.name === b
      );

      if (!p || !q) continue;

      for (let i = 1; i <= 3; i++) {
        const t = i / 4;

        bodyPoints.push({
          name: `${a}_${b}_${i}`,
          x: mix(p.x, q.x, t),
          y: mix(p.y, q.y, t),
          vx: mix(p.vx, q.vx, t),
          vy: mix(p.vy, q.vy, t),
          r: 28
        });
      }
    }

  } else {
    previousLandmarks.clear();

    // Mouse fallback only when no body is detected.
    if (
      mouseX >= 0 &&
      mouseX < width &&
      mouseY >= 0 &&
      mouseY < height
    ) {
      const validPrevious =
        lastMouse.x >= 0 &&
        lastMouse.x < width &&
        lastMouse.y >= 0 &&
        lastMouse.y < height;

      bodyPoints.push({
        name: "mouse",
        x: mouseX,
        y: mouseY,
        r: 45,
        vx: validPrevious
          ? clamp(
              (mouseX - lastMouse.x) / dt,
              -30, 30
            )
          : 0,
        vy: validPrevious
          ? clamp(
              (mouseY - lastMouse.y) / dt,
              -30, 30
            )
          : 0
      });
    }
  }

  lastMouse = {
    x: mouseX,
    y: mouseY
  };
}

// ---------------------------------------------
// SEGMENTATION MASK
// ---------------------------------------------

function getSegmentationSource() {
  if (
    !segmentStarted ||
    !segmentResults.length ||
    millis() - lastSegmentTime >
      OCCLUSION.maxAge
  ) {
    return null;
  }

  const result = segmentResults[0];

  if (
    !result ||
    !result.data ||
    !result.mask
  ) {
    return null;
  }

  return result;
}

function buildOcclusionMask() {
  if (!settings("tracking")) {
    maskLayer.clear();
    return false;
  }

  const result = getSegmentationSource();

  if (result) {
    try {
      const sourceWidth =
        result.mask.width || 640;

      const sourceHeight =
        result.mask.height || 480;

      const data = result.data;

      if (
        data.length !==
        sourceWidth * sourceHeight
      ) {
        throw Error(
          "Unexpected segmentation data length."
        );
      }

      if (!segmentationCanvas) {
        segmentationCanvas =
          document.createElement("canvas");
      }

      if (
        segmentationCanvas.width !== sourceWidth ||
        segmentationCanvas.height !== sourceHeight
      ) {
        segmentationCanvas.width = sourceWidth;
        segmentationCanvas.height = sourceHeight;

        segmentationContext =
          segmentationCanvas.getContext("2d");
      }

      // Rebuild pixel data only when a new
      // segmentation result arrives.
      if (
        processedSegmentVersion !==
        segmentFrameVersion
      ) {
        const imageData =
          segmentationContext.createImageData(
            sourceWidth,
            sourceHeight
          );

        for (let i = 0; i < data.length; i++) {
          const value = data[i];

          const confidence =
            value <= 1
              ? value * 255
              : value;

          const alpha = 255 * norm(
            confidence,
            OCCLUSION.threshold -
              OCCLUSION.edgeSoftness,
            OCCLUSION.threshold +
              OCCLUSION.edgeSoftness
          );

          const index = i * 4;

          imageData.data[index] = 255;
          imageData.data[index + 1] = 255;
          imageData.data[index + 2] = 255;
          imageData.data[index + 3] = alpha;
        }

        segmentationContext.putImageData(
          imageData,
          0, 0
        );

        processedSegmentVersion =
          segmentFrameVersion;
      }

      maskLayer.clear();

      const ctx = maskLayer.drawingContext;

      ctx.save();

      // Mirror to match the displayed webcam.
      ctx.translate(width, 0);
      ctx.scale(-1, 1);

      ctx.drawImage(
        segmentationCanvas,
        0, 0,
        width, height
      );

      ctx.restore();

      return true;

    } catch (error) {
      if (frameCount % 120 === 0) {
        console.warn(
          "Segmentation mask error:",
          error
        );
      }
    }
  }

  if (OCCLUSION.fallback) {
    return buildPoseFallbackMask();
  }

  maskLayer.clear();
  return false;
}

function buildPoseFallbackMask() {
  maskLayer.clear();

  const validPoints = bodyPoints.filter(
    point => point.name !== "mouse"
  );

  if (!validPoints.length) return false;

  maskLayer.noStroke();
  maskLayer.fill(255);

  for (const point of validPoints) {
    maskLayer.circle(
      point.x,
      point.y,
      point.r * 2.3
    );
  }

  const find = name =>
    validPoints.find(p => p.name === name);

  const ls = find("left_shoulder");
  const rs = find("right_shoulder");
  const lh = find("left_hip");
  const rh = find("right_hip");

  if (ls && rs && lh && rh) {
    maskLayer.beginShape();

    maskLayer.vertex(ls.x, ls.y);
    maskLayer.vertex(rs.x, rs.y);
    maskLayer.vertex(rh.x, rh.y);
    maskLayer.vertex(lh.x, lh.y);

    maskLayer.endShape(CLOSE);
  }

  return true;
}

// ---------------------------------------------
// SILHOUETTE COLLISION HELPERS
// ---------------------------------------------

function maskAlpha(x, y) {
  if (
    !bodyMaskActive ||
    !bodyMaskPixels
  ) {
    return 0;
  }

  const px = Math.floor(x);
  const py = Math.floor(y);

  if (
    px < 0 ||
    px >= width ||
    py < 0 ||
    py >= height
  ) {
    return 0;
  }

  const index =
    (py * width + px) * 4;

  return bodyMaskPixels[index + 3] || 0;
}

function isInsideBody(x, y) {
  return maskAlpha(x, y) >
    OCCLUSION.collisionAlpha;
}

function getBodySurfaceNormal(x, y) {
  const distance = 6;

  const left = maskAlpha(
    x - distance, y
  );

  const right = maskAlpha(
    x + distance, y
  );

  const top = maskAlpha(
    x, y - distance
  );

  const bottom = maskAlpha(
    x, y + distance
  );

  let nx = left - right;
  let ny = top - bottom;

  const length = Math.hypot(nx, ny);

  if (length < 0.001) {
    return null;
  }

  return {
    x: nx / length,
    y: ny / length
  };
}

function nearestBodyPoint(x, y) {
  let nearest = null;
  let bestDistance = Infinity;

  for (const point of bodyPoints) {
    if (point.name === "mouse") continue;

    const distance = Math.hypot(
      x - point.x,
      y - point.y
    );

    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = point;
    }
  }

  return nearest;
}

// ---------------------------------------------
// SILHOUETTE COLLISION
// ---------------------------------------------

function resolveSilhouetteCollision(
  particle,
  oldX,
  oldY
) {
  if (
    !bodyMaskActive ||
    !bodyMaskPixels
  ) {
    return false;
  }

  const dx = particle.x - oldX;
  const dy = particle.y - oldY;

  const distance = Math.hypot(dx, dy);

  // Sweep along the movement path to prevent
  // fast particles from tunneling through a body.
  const steps = Math.max(
    1,
    Math.ceil(distance / 3)
  );

  let hitX = null;
  let hitY = null;
  let safeX = oldX;
  let safeY = oldY;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;

    const x = mix(oldX, particle.x, t);
    const y = mix(oldY, particle.y, t);

    if (isInsideBody(x, y)) {
      hitX = x;
      hitY = y;
      break;
    }

    safeX = x;
    safeY = y;
  }

  if (hitX === null) return false;

  let normal = getBodySurfaceNormal(
    hitX,
    hitY
  );

  if (!normal) {
    const nearest = nearestBodyPoint(
      hitX,
      hitY
    );

    if (nearest) {
      const nx = hitX - nearest.x;
      const ny = hitY - nearest.y;
      const length = Math.hypot(nx, ny);

      if (length > 0.001) {
        normal = {
          x: nx / length,
          y: ny / length
        };
      }
    }
  }

  if (!normal) {
    const length = Math.hypot(
      particle.vx,
      particle.vy
    ) || 1;

    normal = {
      x: -particle.vx / length,
      y: -particle.vy / length
    };
  }

  // Keep the particle outside the silhouette.
  particle.x = safeX;
  particle.y = safeY;

  const particleRadius =
    particle.size *
    Number($("particleSize").value);

  for (let i = 0; i < 24; i++) {
    const edgeX =
      particle.x + normal.x * particleRadius;

    const edgeY =
      particle.y + normal.y * particleRadius;

    if (
      !isInsideBody(particle.x, particle.y) &&
      !isInsideBody(edgeX, edgeY)
    ) {
      break;
    }

    particle.x += normal.x * 2;
    particle.y += normal.y * 2;
  }

  const nearest = nearestBodyPoint(
    hitX,
    hitY
  );

  const bodyVX = nearest ? nearest.vx : 0;
  const bodyVY = nearest ? nearest.vy : 0;

  // Reflect relative to the moving body.
  const rvx = particle.vx - bodyVX;
  const rvy = particle.vy - bodyVY;

  const into =
    rvx * normal.x +
    rvy * normal.y;

  if (into < 0) {
    const restitution = 0.55;

    particle.vx -=
      (1 + restitution) * into * normal.x;

    particle.vy -=
      (1 + restitution) * into * normal.y;
  }

  // Transfer some body momentum to create
  // a water-wading effect.
  particle.vx += bodyVX * 0.22;
  particle.vy += bodyVY * 0.22;

  return true;
}

// ---------------------------------------------
// BODYPOSE FALLBACK COLLISION
// ---------------------------------------------

function resolveLandmarkCollision(particle) {
  for (const point of bodyPoints) {
    const dx = particle.x - point.x;
    const dy = particle.y - point.y;

    const distance = Math.hypot(dx, dy);

    const minDistance =
      point.r +
      particle.size *
      Number($("particleSize").value);

    if (distance >= minDistance) {
      continue;
    }

    const nx =
      distance > 0.001
        ? dx / distance
        : 1;

    const ny =
      distance > 0.001
        ? dy / distance
        : 0;

    particle.x =
      point.x + nx * minDistance;

    particle.y =
      point.y + ny * minDistance;

    const rvx =
      particle.vx - point.vx;

    const rvy =
      particle.vy - point.vy;

    const into =
      rvx * nx + rvy * ny;

    if (into < 0) {
      particle.vx -=
        1.25 * into * nx;

      particle.vy -=
        1.25 * into * ny;
    }

    particle.vx += point.vx * 0.16;
    particle.vy += point.vy * 0.16;

    return true;
  }

  return false;
}

// ---------------------------------------------
// TEMPERATURE
// ---------------------------------------------

function temperatureSpeed(fahrenheit) {
  const t = norm(
    fahrenheit,
    -40,
    185
  );

  return mix(
    0.35,
    5.2,
    Math.pow(t, 1.65)
  );
}

function drawVignette(fahrenheit) {
  const hot = norm(
    fahrenheit,
    75,
    110
  );

  const isHot = fahrenheit >= 75;

  const strength = isHot
    ? mix(0.12, 0.84, hot)
    : mix(
        0.72,
        0.10,
        norm(fahrenheit, -40, 75)
      );

  const start = isHot
    ? mix(
        0.68,
        0.12,
        norm(fahrenheit, 85, 115)
      )
    : 0.67;

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.hypot(cx, cy);

  const ctx = drawingContext;

  ctx.save();

  const gradient =
    ctx.createRadialGradient(
      cx, cy, radius * start,
      cx, cy, radius
    );

  const rgb = isHot
    ? [255, 73, 35]
    : [87, 175, 255];

  gradient.addColorStop(
    0,
    `rgba(${rgb.join(",")},0)`
  );

  gradient.addColorStop(
    1,
    `rgba(${rgb.join(",")},${strength})`
  );

  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.restore();
}

// ---------------------------------------------
// PARTICLE CLASS
// ---------------------------------------------

class Particle {
  constructor(kind) {
    this.kind = kind;

    this.x = random(width);
    this.y = random(height);

    const angle = random(TWO_PI);

    this.vx = cos(angle);
    this.vy = sin(angle);

    this.size = random(2.2, 4.0);

    this.visible = true;
    this.stuck = null;
  }

  step(dt, targetSpeed, humidity) {
    const stickiness = norm(
      humidity,
      40,
      95
    );

    const clump = norm(
      humidity,
      45,
      90
    );

    // -----------------------------------------
    // ATTACHED PARTICLES
    // -----------------------------------------

    if (this.stuck) {
      const anchor = bodyPoints.find(
        point =>
          point.name === this.stuck.name
      );

      const motion = anchor
        ? Math.hypot(
            anchor.vx,
            anchor.vy
          )
        : 0;

      // Fast movement releases particles more
      // easily in low humidity.
      const releaseChance =
        (
          0.001 +
          motion * 0.003
        ) *
        (1 - stickiness * 0.85) *
        dt;

      if (
        !anchor ||
        random() < releaseChance
      ) {
        if (anchor) {
          this.vx += anchor.vx * 0.45;
          this.vy += anchor.vy * 0.45;
        }

        this.stuck = null;

      } else {
        this.x = mix(
          this.x,
          anchor.x + this.stuck.ox,
          Math.min(1, 0.24 * dt)
        );

        this.y = mix(
          this.y,
          anchor.y + this.stuck.oy,
          Math.min(1, 0.24 * dt)
        );

        this.render();
        return;
      }
    }

    // -----------------------------------------
    // GAS-LIKE MOVEMENT
    // -----------------------------------------

    const turn =
      random(-0.075, 0.075) * dt;

    const c = Math.cos(turn);
    const s = Math.sin(turn);

    const nx =
      this.vx * c - this.vy * s;

    const ny =
      this.vx * s + this.vy * c;

    this.vx = nx;
    this.vy = ny;

    // -----------------------------------------
    // HUMIDITY CLUSTERING
    // -----------------------------------------

    if (
      clump > 0.01 &&
      random() < 0.15 * dt
    ) {
      const nearby = random(particles);

      if (
        nearby !== this &&
        nearby.kind === this.kind
      ) {
        const dx =
          nearby.x - this.x;

        const dy =
          nearby.y - this.y;

        const distance =
          Math.hypot(dx, dy);

        if (
          distance > 3 &&
          distance < 90
        ) {
          this.vx +=
            dx / distance *
            0.11 * clump;

          this.vy +=
            dy / distance *
            0.11 * clump;
        }
      }
    }

    // Temperature increases particle speed.
    const speed =
      Math.hypot(this.vx, this.vy) || 1;

    const desired =
      targetSpeed *
      (1 - 0.32 * clump);

    this.vx = mix(
      this.vx,
      this.vx / speed * desired,
      Math.min(1, 0.08 * dt)
    );

    this.vy = mix(
      this.vy,
      this.vy / speed * desired,
      Math.min(1, 0.08 * dt)
    );

    const oldX = this.x;
    const oldY = this.y;

    this.x += this.vx * dt;
    this.y += this.vy * dt;

    // -----------------------------------------
    // BODY COLLISION
    // -----------------------------------------

    let collided = false;

    if (
      settings("tracking") &&
      bodyMaskActive
    ) {
      collided = resolveSilhouetteCollision(
        this,
        oldX,
        oldY
      );

    } else {
      collided = resolveLandmarkCollision(this);
    }

    // -----------------------------------------
    // HUMIDITY ADHESION
    // -----------------------------------------

    if (
      collided &&
      stickiness > 0.05 &&
      random() < stickiness * 0.10 * dt
    ) {
      const nearest = nearestBodyPoint(
        this.x,
        this.y
      );

      if (
        nearest &&
        Math.hypot(
          nearest.vx,
          nearest.vy
        ) < 9
      ) {
        this.stuck = {
          name: nearest.name,
          ox: this.x - nearest.x,
          oy: this.y - nearest.y
        };
      }
    }

    // -----------------------------------------
    // SCREEN BOUNDARIES
    // -----------------------------------------

    if (this.x < 0) {
      this.x = 0;
      this.vx = Math.abs(this.vx);
    }

    if (this.x > width) {
      this.x = width;
      this.vx = -Math.abs(this.vx);
    }

    if (this.y < 0) {
      this.y = 0;
      this.vy = Math.abs(this.vy);
    }

    if (this.y > height) {
      this.y = height;
      this.vy = -Math.abs(this.vy);
    }

    this.render();
  }

  render() {
    const g = trailLayer;

    const color = this.kind === "co2"
      ? [80, 238, 147]
      : [69, 173, 255];

    const radius =
      this.size *
      Number($("particleSize").value);

    g.noStroke();

    g.drawingContext.shadowBlur =
      radius * 3;

    g.drawingContext.shadowColor =
      `rgba(${color.join(",")},0.85)`;

    g.fill(...color, 210);

    g.circle(
      this.x,
      this.y,
      radius * 2
    );

    g.drawingContext.shadowBlur = 0;
  }
}

// ---------------------------------------------
// PARTICLE OCCLUSION
// ---------------------------------------------

function drawOccludedParticles() {
  maskedTrails.clear();

  maskedTrails.image(
    trailLayer,
    0, 0
  );

  if (
    OCCLUSION.enabled &&
    bodyMaskActive
  ) {
    const ctx =
      maskedTrails.drawingContext;

    ctx.save();

    ctx.globalCompositeOperation =
      "destination-out";

    ctx.drawImage(
      maskLayer.canvas,
      0, 0
    );

    ctx.restore();
  }

  image(
    maskedTrails,
    0, 0
  );
}

// ---------------------------------------------
// MAIN DRAW LOOP
// ---------------------------------------------

function draw() {
  if (!launched) {
    background(8, 18, 25);
    return;
  }

  const dt = clamp(
    deltaTime / FRAME_MS,
    0.25,
    2
  );

  const rows = datasets[selected] || [];

  if (
    playing &&
    rows.length > 1
  ) {
    rowPosition = (
      rowPosition +
      deltaTime / ROW_MS *
      Number($("speed").value)
    ) % rows.length;
  }

  if (frameCount % 8 === 0) {
    updateTimeline();
  }

  const reading = currentReading();

  background(8, 18, 25);

  // -----------------------------------------
  // WEBCAM BACKGROUND
  // -----------------------------------------

  if (
    cameraReady &&
    settings("camera") &&
    camera.elt.readyState >= 2
  ) {
    push();

    translate(width, 0);
    scale(-1, 1);

    image(
      camera,
      0, 0,
      width, height
    );

    pop();

    const visibility =
      Number($("cameraOpacity").value) /
      100;

    noStroke();

    fill(
      4, 13, 21,
      210 * (1 - visibility)
    );

    rect(
      0, 0,
      width, height
    );
  }

  // -----------------------------------------
  // FADE PARTICLE TRAILS
  // -----------------------------------------

  const trailContext =
    trailLayer.drawingContext;

  trailContext.save();

  trailContext.globalCompositeOperation =
    "destination-out";

  trailContext.fillStyle =
    "rgba(0,0,0,0.22)";

  trailContext.fillRect(
    0, 0,
    width, height
  );

  trailContext.restore();

  // -----------------------------------------
  // UPDATE BODY TRACKING
  // -----------------------------------------

  updateBodyPoints(dt);

  // Build the segmentation mask BEFORE
  // calculating particle collisions.
  bodyMaskActive =
    OCCLUSION.enabled &&
    buildOcclusionMask();

  // Read mask pixels once per frame.
  bodyMaskPixels = null;

  if (bodyMaskActive) {
    maskLayer.loadPixels();
    bodyMaskPixels = maskLayer.pixels;
  }

  // -----------------------------------------
  // PARTICLE DENSITY AND SPEED
  // -----------------------------------------

  const targetSpeed =
    temperatureSpeed(reading.TempF);

  const co2Target = Math.round(
    mix(
      12,
      MAX_PARTICLES / 2,
      norm(reading.eCO2, 400, 2000)
    )
  );

  const tvocTarget = Math.round(
    mix(
      8,
      MAX_PARTICLES / 2,
      norm(reading.TVOC, 0, 2200)
    )
  );

  let co2Count = 0;
  let tvocCount = 0;

  for (const particle of particles) {
    if (particle.kind === "co2") {
      particle.visible =
        settings("showCO2") &&
        co2Count++ < co2Target;

    } else {
      particle.visible =
        settings("showTVOC") &&
        tvocCount++ < tvocTarget;
    }

    if (particle.visible) {
      particle.step(
        dt,
        targetSpeed,
        reading.Hum
      );
    }
  }

  // -----------------------------------------
  // OCCLUDED PARTICLES
  // -----------------------------------------

  drawOccludedParticles();

  // -----------------------------------------
  // TEMPERATURE VIGNETTE
  // -----------------------------------------

  if (settings("showTemp")) {
    drawVignette(reading.TempF);
  }

  if (settings("debug")) {
    drawDebug();
  }

  // -----------------------------------------
  // SENSOR READINGS
  // -----------------------------------------

  if (frameCount % 12 === 0) {
    $("readings").innerHTML = `
      Temperature:
      <b>${reading.TempF.toFixed(1)}°F</b><br>

      Humidity:
      <b>${reading.Hum.toFixed(1)}% RH</b><br>

      eCO2:
      <b>${Math.round(reading.eCO2)} ppm</b><br>

      TVOC:
      <b>${Math.round(reading.TVOC)}</b><br>

      Reading:
      <b>${Math.floor(rowPosition) + 1}/${rows.length}</b>
    `;
  }
}

// ---------------------------------------------
// DEBUG
// ---------------------------------------------

function drawDebug() {
  push();

  noFill();
  stroke(255, 220, 120, 180);

  for (const point of bodyPoints) {
    circle(
      point.x,
      point.y,
      point.r * 2
    );
  }

  pop();
}

// ---------------------------------------------
// WINDOW RESIZE
// ---------------------------------------------

function windowResized() {
  resizeCanvas(
    windowWidth,
    windowHeight
  );

  initializeLayers();
}

// ---------------------------------------------
// PRE-LAUNCH SETTINGS PREVIEW
// ---------------------------------------------

function initSettingsPreview() {
  const el = $("settingsPreview");

  if (!el) return;

  const ctx = el.getContext("2d");

  const dots = Array.from(
    { length: 95 },
    (_, i) => ({
      x: Math.random(),
      y: Math.random(),

      vx:
        (Math.random() - 0.5) *
        0.0025,

      vy:
        (Math.random() - 0.5) *
        0.0025,

      kind: i % 2,

      base:
        1.3 + Math.random() * 1.2
    })
  );

  let previous = 0;

  function render(time) {
    requestAnimationFrame(render);

    if ($("launch-screen").hidden) {
      return;
    }

    if (time - previous < 25) {
      return;
    }

    const dt = Math.min(
      (time - previous) / 16.67 || 1,
      3
    );

    previous = time;

    const bounds =
      el.getBoundingClientRect();

    if (
      !bounds.width ||
      !bounds.height
    ) return;

    const dpr = Math.min(
      window.devicePixelRatio || 1,
      2
    );

    const w = Math.round(
      bounds.width * dpr
    );

    const h = Math.round(
      bounds.height * dpr
    );

    if (
      el.width !== w ||
      el.height !== h
    ) {
      el.width = w;
      el.height = h;
    }

    ctx.setTransform(
      dpr, 0, 0, dpr, 0, 0
    );

    const W = bounds.width;
    const H = bounds.height;

    const visibility =
      Number($("cameraOpacity").value) /
      100;

    const scale =
      Number($("particleSize").value);

    // ---------------------------------------
    // SIMULATED CAMERA BACKGROUND
    // ---------------------------------------

    const bg =
      ctx.createLinearGradient(
        0, 0, W, H
      );

    bg.addColorStop(
      0,
      "#506c77"
    );

    bg.addColorStop(
      1,
      "#b4b5a5"
    );

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // ---------------------------------------
    // SIMULATED VISITOR
    // ---------------------------------------

    ctx.fillStyle = "#374e56";

    ctx.beginPath();

    ctx.ellipse(
      W * 0.52,
      H * 0.33,
      H * 0.13,
      H * 0.18,
      0,
      0,
      Math.PI * 2
    );

    ctx.fill();

    ctx.beginPath();

    ctx.moveTo(
      W * 0.42,
      H * 0.49
    );

    ctx.quadraticCurveTo(
      W * 0.51,
      H * 0.44,
      W * 0.62,
      H * 0.49
    );

    ctx.lineTo(
      W * 0.70,
      H * 1.12
    );

    ctx.lineTo(
      W * 0.32,
      H * 1.12
    );

    ctx.closePath();
    ctx.fill();

    // ---------------------------------------
    // BACKGROUND VISIBILITY
    // ---------------------------------------

    ctx.fillStyle =
      `rgba(4,13,21,${1 - visibility})`;

    ctx.fillRect(
      0, 0,
      W, H
    );

    // ---------------------------------------
    // ANIMATED PARTICLES
    // ---------------------------------------

    for (const p of dots) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (
        p.x < 0 ||
        p.x > 1
      ) {
        p.vx *= -1;
      }

      if (
        p.y < 0 ||
        p.y > 1
      ) {
        p.vy *= -1;
      }

      p.x = clamp(p.x, 0, 1);
      p.y = clamp(p.y, 0, 1);

      const x = p.x * W;
      const y = p.y * H;
      const radius = p.base * scale;

      const color = p.kind
        ? "74,181,255"
        : "79,241,153";

      ctx.shadowBlur =
        radius * 2.5;

      ctx.shadowColor =
        `rgba(${color},0.9)`;

      ctx.fillStyle =
        `rgba(${color},0.95)`;

      ctx.beginPath();

      ctx.arc(
        x,
        y,
        radius,
        0,
        Math.PI * 2
      );

      ctx.fill();
    }

    ctx.shadowBlur = 0;
  }

  requestAnimationFrame(render);
}

import * as THREE from 'three';

export interface PageCurlUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uFrontMap: THREE.IUniform<THREE.Texture | null>;
  uBackMap: THREE.IUniform<THREE.Texture | null>;
  uHasFrontMap: THREE.IUniform<number>;
  uHasBackMap: THREE.IUniform<number>;
  uProgress: THREE.IUniform<number>;
  uCurlStrength: THREE.IUniform<number>;
  uCornerBias: THREE.IUniform<number>;
  uPageWidth: THREE.IUniform<number>;
  uPageHeight: THREE.IUniform<number>;
  uFrontFit: THREE.IUniform<THREE.Vector4>;
  uBackFit: THREE.IUniform<THREE.Vector4>;
  uIsHard: THREE.IUniform<number>;
  uOpacity: THREE.IUniform<number>;
  uShininess: THREE.IUniform<number>;
  uShadowEdge: THREE.IUniform<number>;
  uShadowReceive: THREE.IUniform<number>;
  uGutterStrength: THREE.IUniform<number>;
  uLightDir: THREE.IUniform<THREE.Vector3>;
  uPaperColor: THREE.IUniform<THREE.Color>;
  uEdgeColor: THREE.IUniform<THREE.Color>;
}

const VERTEX_SHADER = /* glsl */ `
precision highp float;

uniform float uProgress;
uniform float uCurlStrength;
uniform float uCornerBias;
uniform float uPageWidth;
uniform float uPageHeight;
uniform float uIsHard;
uniform float uGutterStrength;

out vec2 vUv;
out vec3 vLocalNormal;
out vec3 vWorldNormal;
out vec3 vWorldPos;
out float vPageT;
out float vCurlShade;

const float PI = 3.14159265359;

vec3 deformPosition(vec3 p) {
  // x is in [0, uPageWidth] from spine to outer edge
  float t = clamp(p.x / max(uPageWidth, 0.0001), 0.0, 1.0);
  float vNorm = clamp(p.y / max(uPageHeight * 0.5, 0.0001), -1.0, 1.0);

  float baseTheta = clamp(uProgress, 0.0, 1.0) * PI;
  float midSin = sin(baseTheta);

  // Integrate a circular arc along the sheet. The chord shortens as the page
  // bends, so print does not stretch at the free edge.
  float flex = uIsHard < 0.5 ? midSin * uCurlStrength : 0.0;
  float bend = flex * (1.35 * cos(baseTheta) + 0.48 * uCornerBias * vNorm);
  float halfArc = 0.5 * bend * t;
  float chord = p.x * (abs(halfArc) < 0.0001 ? 1.0 : sin(halfArc) / halfArc);
  float angle = baseTheta - 0.62 * bend + halfArc;
  float tangent = angle + halfArc;
  float rx = chord * cos(angle) - p.z * sin(tangent);
  float rz = chord * sin(angle) + p.z * cos(tangent);
  // Keep the hinge fixed while the outer edge lifts.
  rz += uGutterStrength * (0.015 - 0.027 * t) + 0.06 * midSin * t;

  return vec3(rx, p.y, rz);
}

void main() {
  vUv = uv;
  vLocalNormal = normal;
  vPageT = clamp(position.x / max(uPageWidth, 0.0001), 0.0, 1.0);

  vec3 deformed = deformPosition(position);

  // Finite-difference tangent vectors for smooth curled normals
  float epsX = max(uPageWidth * 0.004, 0.001);
  float epsY = max(uPageHeight * 0.004, 0.001);
  vec3 px = deformPosition(position + vec3(epsX, 0.0, 0.0));
  vec3 py = deformPosition(position + vec3(0.0, epsY, 0.0));

  vec3 dX = normalize(px - deformed);
  vec3 dY = normalize(py - deformed);
  vec3 surfaceNormal = normalize(cross(dX, dY));

  vec3 localN;
  if (normal.z > 0.5) {
    localN = surfaceNormal;
  } else if (normal.z < -0.5) {
    localN = -surfaceNormal;
  } else {
    // Rotate edge normals around spine according to local angle
    float baseTheta = clamp(uProgress, 0.0, 1.0) * PI;
    float c = cos(baseTheta);
    float s = sin(baseTheta);
    localN = normalize(vec3(
      normal.x * c - normal.z * s,
      normal.y,
      normal.x * s + normal.z * c
    ));
  }

  vCurlShade = sin(clamp(uProgress, 0.0, 1.0) * PI) * (1.0 - vPageT * 0.35);

  vec4 worldPos = modelMatrix * vec4(deformed, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * localN);

  // Keep the raised edge inside the fit-to-page margin without flattening
  // the surface normals used for lighting or changing resting pages.
  float lift = max(0.0, worldPos.z - 0.02);
  float limit = 0.055 * cameraPosition.z;
  worldPos.z -= lift * lift / (limit + lift);
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uFrontMap;
uniform sampler2D uBackMap;
uniform float uHasFrontMap;
uniform float uHasBackMap;
uniform vec4 uFrontFit;
uniform vec4 uBackFit;
uniform float uOpacity;
uniform float uShininess;
uniform float uShadowEdge;
uniform float uShadowReceive;
uniform float uGutterStrength;
uniform vec3 uLightDir;
uniform vec3 uPaperColor;
uniform vec3 uEdgeColor;

in vec2 vUv;
in vec3 vLocalNormal;
in vec3 vWorldNormal;
in vec3 vWorldPos;
in float vPageT;
in float vCurlShade;

out vec4 fragColor;

vec3 linearToSrgb(vec3 c) {
  vec3 clamped = max(c, vec3(0.0));
  vec3 low = clamped * 12.92;
  vec3 high = 1.055 * pow(clamped, vec3(0.41666667)) - 0.055;
  return mix(high, low, vec3(lessThanEqual(clamped, vec3(0.0031308))));
}

void main() {
  if (uOpacity <= 0.0) discard;
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uLightDir);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 H = normalize(L + V);

  vec3 albedo = uPaperColor;
  bool isFront = vLocalNormal.z > 0.5;
  bool isBack = vLocalNormal.z < -0.5;

  if (isFront) {
    vec2 frontUv = vec2(vUv.x, 1.0 - vUv.y);
    vec2 fitUv = (frontUv - uFrontFit.xy) / max(uFrontFit.zw, vec2(0.0001));
    bool insideFit =
      fitUv.x >= 0.0 && fitUv.x <= 1.0 && fitUv.y >= 0.0 && fitUv.y <= 1.0;
    if (uHasFrontMap > 0.5 && insideFit) {
      albedo = texture(uFrontMap, fitUv).rgb;
    } else {
      // Subtle paper grain fallback while page bitmap renders
      float grain = fract(sin(dot(frontUv * 120.0, vec2(12.9898, 78.233))) * 43758.5453);
      albedo = mix(uPaperColor, uPaperColor * 0.97, grain * 0.35);
    }
  } else if (isBack) {
    // BoxGeometry's -Z face UVs already align left-to-right after 180deg Y rotation; flip Y for top-origin ImageBitmap
    vec2 backUv = vec2(vUv.x, 1.0 - vUv.y);
    vec2 fitUv = (backUv - uBackFit.xy) / max(uBackFit.zw, vec2(0.0001));
    bool insideFit =
      fitUv.x >= 0.0 && fitUv.x <= 1.0 && fitUv.y >= 0.0 && fitUv.y <= 1.0;
    if (uHasBackMap > 0.5 && insideFit) {
      albedo = texture(uBackMap, fitUv).rgb;
    } else {
      float grain = fract(sin(dot(backUv * 120.0, vec2(12.9898, 78.233))) * 43758.5453);
      albedo = mix(uPaperColor, uPaperColor * 0.97, grain * 0.35);
    }
  } else {
    // Thin paper edge stack shading
    float stripes = 0.94 + 0.06 * sin(vUv.x * 16.0);
    albedo = uEdgeColor * stripes;
  }

  // Soft, feathered inner-gutter occlusion (only for pages that face another
  // page). Single covers / single-page mode pass 0 so no hard spine band shows.
  float gutterShadow = mix(
    1.0 - 0.16 * uGutterStrength,
    1.0,
    smoothstep(0.0, 0.045, vPageT)
  );

  // Diffuse & Blinn-Phong specular highlight on curled page
  float ndotl = max(dot(N, L), 0.0);
  float lighting = mix(1.0, 0.73 + 0.27 * ndotl, vCurlShade);

  float spec = pow(max(dot(N, H), 0.0), max(uShininess, 2.0));
  float specMask = (isFront || isBack) ? 0.075 * vCurlShade : 0.025;

  // The penumbra follows the projected edge across the receiving page.
  float distanceToEdge = max(0.0, vPageT - uShadowEdge);
  float castShadow = 1.0 - 0.44 * uShadowReceive * exp(-distanceToEdge * 6.0);
  if (isBack) lighting *= 1.0 - 0.36 * vCurlShade * (0.35 + vPageT);

  vec3 lit = albedo * lighting * gutterShadow * castShadow + vec3(spec * specMask);
  fragColor = vec4(linearToSrgb(lit), uOpacity);
}
`;

export function createPageCurlMaterial(
  pageWidth: number,
  pageHeight: number,
): { material: THREE.ShaderMaterial; uniforms: PageCurlUniforms } {
  const uniforms: PageCurlUniforms = {
    uFrontMap: { value: null },
    uBackMap: { value: null },
    uHasFrontMap: { value: 0 },
    uHasBackMap: { value: 0 },
    uProgress: { value: 0 },
    uCurlStrength: { value: 0.65 },
    uCornerBias: { value: 0 },
    uPageWidth: { value: pageWidth },
    uPageHeight: { value: pageHeight },
    uFrontFit: { value: new THREE.Vector4(0, 0, 1, 1) },
    uBackFit: { value: new THREE.Vector4(0, 0, 1, 1) },
    uIsHard: { value: 0 },
    uOpacity: { value: 1 },
    uShininess: { value: 24 },
    uShadowEdge: { value: 0 },
    uShadowReceive: { value: 0 },
    uGutterStrength: { value: 0 },
    uLightDir: { value: new THREE.Vector3(-0.35, 0.55, 0.85).normalize() },
    uPaperColor: { value: new THREE.Color('#fbfaf6') },
    uEdgeColor: { value: new THREE.Color('#e6e2d8') },
  };

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });

  return { material, uniforms };
}

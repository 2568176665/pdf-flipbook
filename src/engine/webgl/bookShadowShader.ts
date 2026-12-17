import * as THREE from 'three';

export interface BookShadowUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uBookHalf: THREE.IUniform<THREE.Vector2>;
  uPlaneSize: THREE.IUniform<THREE.Vector2>;
  uShadowOffset: THREE.IUniform<THREE.Vector2>;
  uCornerRadius: THREE.IUniform<number>;
  uStrength: THREE.IUniform<number>;
  uShadowColor: THREE.IUniform<THREE.Color>;
}

const VERTEX_SHADER = /* glsl */ `
out vec2 vUv;
out float vScreenY;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vScreenY = gl_Position.y / gl_Position.w;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec2 uBookHalf;
uniform vec2 uPlaneSize;
uniform vec2 uShadowOffset;
uniform float uCornerRadius;
uniform float uStrength;
uniform vec3 uShadowColor;

in vec2 vUv;
in float vScreenY;
out vec4 fragColor;

float sdRoundRect(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + vec2(radius);
  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
}

void main() {
  vec2 p = (vUv - 0.5) * uPlaneSize;
  vec2 shadowPoint = p - uShadowOffset;
  float d = sdRoundRect(shadowPoint, uBookHalf, uCornerRadius);

  // Two-layer soft shadow: a tighter contact shadow right under the paper
  // block and a wide, heavily feathered ambient penumbra around it.
  float contact = 1.0 - smoothstep(-0.035, 0.06, d);
  float penumbra = 1.0 - smoothstep(-0.06, 0.24, d);
  float alpha = (contact * 0.42 + penumbra * 0.58) * uStrength;

  // Slightly denser toward the bottom (light from the upper left), matching
  // the studio-like lighting used for the page curl.
  float verticalWeight = mix(
    1.0,
    0.86,
    smoothstep(-uBookHalf.y * 1.2, uBookHalf.y * 0.9, shadowPoint.y)
  );
  alpha *= verticalWeight * (1.0 - smoothstep(0.92, 1.0, abs(vScreenY)));

  fragColor = vec4(uShadowColor, clamp(alpha, 0.0, 0.75));
}
`;

export function createBookShadowMaterial(): {
  material: THREE.ShaderMaterial;
  uniforms: BookShadowUniforms;
} {
  const uniforms: BookShadowUniforms = {
    uBookHalf: { value: new THREE.Vector2(1, 1) },
    uPlaneSize: { value: new THREE.Vector2(3, 2.5) },
    uShadowOffset: { value: new THREE.Vector2(0.015, -0.04) },
    uCornerRadius: { value: 0.025 },
    uStrength: { value: 0.32 },
    uShadowColor: { value: new THREE.Color('#05080f') },
  };

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });

  return { material, uniforms };
}

/**
 * Small WebGL 1 renderer for the product stage. It renders the parsed OBJ
 * groups with flat shading, a world-space floor grid and per-group explosion
 * offsets. There is no canvas-2D pretend-3D path: if WebGL is missing the app
 * reports an explicit unsupported state instead.
 */
import { clamp, lookAt, multiply, orbitEye, perspective, STAGE_FOV_Y, translation } from './math3d';
import { explodeOffset, type SceneFrame } from './motion';
import type { MeshGroup, ObjModel } from './obj';

const MODEL_VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uMvp;
varying vec3 vNormal;
void main() {
  vNormal = aNormal;
  gl_Position = uMvp * vec4(aPosition, 1.0);
}
`;

const MODEL_FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vNormal;
uniform vec3 uColor;
void main() {
  vec3 normal = normalize(vNormal);
  float key = max(dot(normal, normalize(vec3(0.5, 0.82, 0.42))), 0.0);
  float fill = max(dot(normal, normalize(vec3(-0.62, 0.22, -0.5))), 0.0);
  vec3 lit = uColor * (0.2 + 0.72 * key + 0.16 * fill);
  gl_FragColor = vec4(lit, 1.0);
}
`;

const LINE_VERTEX_SHADER = `
attribute vec3 aPosition;
uniform mat4 uMvp;
void main() {
  gl_Position = uMvp * vec4(aPosition, 1.0);
}
`;

const LINE_FRAGMENT_SHADER = `
precision mediump float;
uniform vec3 uColor;
void main() {
  gl_FragColor = vec4(uColor, 1.0);
}
`;

const GROUP_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.93, 0.63, 0.32],
  [0.4, 0.72, 0.7],
  [0.71, 0.73, 0.68],
  [0.86, 0.45, 0.36],
  [0.42, 0.58, 0.84],
  [0.76, 0.57, 0.88],
  [0.56, 0.78, 0.56],
];

type GroupBuffer = {
  group: MeshGroup;
  positions: WebGLBuffer;
  normals: WebGLBuffer;
  count: number;
};

export type StageRenderer = {
  render(model: ObjModel, frame: SceneFrame): void;
  resize(cssWidth: number, cssHeight: number): void;
  /** Drawing-buffer aspect used by the projection. */
  aspect(): number;
  dispose(): void;
};

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(gl: WebGLRenderingContext, vertexSource: string, fragmentSource: string) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) {
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function createBuffer(gl: WebGLRenderingContext, data: Float32Array) {
  const buffer = gl.createBuffer();
  if (!buffer) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return buffer;
}

function gridFor(model: ObjModel) {
  const extent = Math.max(model.radius * 2.8, 2.5);
  const divisions = 10;
  const y = model.floorY - model.radius * 0.004;
  const cx = model.center.x;
  const cz = model.center.z;
  const points: number[] = [];
  for (let index = 0; index <= divisions; index += 1) {
    const offset = -extent + (extent * 2 * index) / divisions;
    points.push(cx - extent, y, cz + offset, cx + extent, y, cz + offset);
    points.push(cx + offset, y, cz - extent, cx + offset, y, cz + extent);
  }
  return new Float32Array(points);
}

export function createStageRenderer(canvas: HTMLCanvasElement): StageRenderer | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', {
      antialias: true,
      alpha: false,
      depth: true,
      preserveDrawingBuffer: true,
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const context = gl;

  const modelProgram = linkProgram(context, MODEL_VERTEX_SHADER, MODEL_FRAGMENT_SHADER);
  const lineProgram = linkProgram(context, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
  if (!modelProgram || !lineProgram) {
    if (modelProgram) context.deleteProgram(modelProgram);
    if (lineProgram) context.deleteProgram(lineProgram);
    return null;
  }

  const modelPosition = context.getAttribLocation(modelProgram, 'aPosition');
  const modelNormal = context.getAttribLocation(modelProgram, 'aNormal');
  const modelMvp = context.getUniformLocation(modelProgram, 'uMvp');
  const modelColor = context.getUniformLocation(modelProgram, 'uColor');
  const linePosition = context.getAttribLocation(lineProgram, 'aPosition');
  const lineMvp = context.getUniformLocation(lineProgram, 'uMvp');
  const lineColor = context.getUniformLocation(lineProgram, 'uColor');
  if (
    modelPosition < 0 ||
    modelNormal < 0 ||
    !modelMvp ||
    !modelColor ||
    linePosition < 0 ||
    !lineMvp ||
    !lineColor
  ) {
    context.deleteProgram(modelProgram);
    context.deleteProgram(lineProgram);
    return null;
  }

  let disposed = false;
  let currentModel: ObjModel | null = null;
  let groupBuffers: GroupBuffer[] = [];
  let gridBuffer: WebGLBuffer | null = null;
  let gridCount = 0;
  let lastFrame: SceneFrame | null = null;

  function releaseModel() {
    for (const buffer of groupBuffers) {
      context.deleteBuffer(buffer.positions);
      context.deleteBuffer(buffer.normals);
    }
    groupBuffers = [];
    if (gridBuffer) {
      context.deleteBuffer(gridBuffer);
      gridBuffer = null;
    }
    gridCount = 0;
    currentModel = null;
  }

  function uploadModel(model: ObjModel) {
    releaseModel();
    const uploaded: GroupBuffer[] = [];
    for (const group of model.groups) {
      const positions = createBuffer(context, group.positions);
      const normals = createBuffer(context, group.normals);
      if (!positions || !normals) {
        if (positions) context.deleteBuffer(positions);
        if (normals) context.deleteBuffer(normals);
        for (const buffer of uploaded) {
          context.deleteBuffer(buffer.positions);
          context.deleteBuffer(buffer.normals);
        }
        throw new Error('无法上传模型到 GPU。');
      }
      uploaded.push({
        group,
        positions,
        normals,
        count: group.positions.length / 3,
      });
    }
    const grid = gridFor(model);
    gridBuffer = createBuffer(context, grid);
    if (!gridBuffer) {
      for (const buffer of uploaded) {
        context.deleteBuffer(buffer.positions);
        context.deleteBuffer(buffer.normals);
      }
      throw new Error('无法创建舞台网格。');
    }
    gridCount = grid.length / 3;
    groupBuffers = uploaded;
    currentModel = model;
  }

  function draw() {
    const width = Math.max(1, canvas.width);
    const height = Math.max(1, canvas.height);
    context.viewport(0, 0, width, height);
    context.clearColor(0.035, 0.047, 0.053, 1);
    context.clear(context.COLOR_BUFFER_BIT | context.DEPTH_BUFFER_BIT);
    context.enable(context.DEPTH_TEST);
    context.depthFunc(context.LEQUAL);
    context.disable(context.CULL_FACE);
    context.disable(context.BLEND);

    if (!currentModel || !lastFrame) return;

    const model = currentModel;
    const frame = lastFrame;
    const projection = perspective(
      STAGE_FOV_Y,
      width / height,
      Math.max(model.radius * 0.01, 0.001),
      Math.max(100, model.radius * 80),
    );
    const view = lookAt(orbitEye(model.center, model.radius, frame.view), model.center, {
      x: 0,
      y: 1,
      z: 0,
    });
    const viewProjection = multiply(projection, view);

    context.useProgram(lineProgram);
    context.uniformMatrix4fv(lineMvp, false, viewProjection);
    context.uniform3f(lineColor, 0.12, 0.19, 0.21);
    if (gridBuffer) {
      context.bindBuffer(context.ARRAY_BUFFER, gridBuffer);
      context.enableVertexAttribArray(linePosition);
      context.vertexAttribPointer(linePosition, 3, context.FLOAT, false, 0, 0);
      context.drawArrays(context.LINES, 0, gridCount);
    }

    context.useProgram(modelProgram);
    for (const [index, buffer] of groupBuffers.entries()) {
      const offset = explodeOffset(
        buffer.group.center,
        model.center,
        model.radius,
        frame.explode,
        index,
      );
      const mvp = multiply(viewProjection, translation(offset.x, offset.y, offset.z));
      context.uniformMatrix4fv(modelMvp, false, mvp);
      const color = GROUP_COLORS[index % GROUP_COLORS.length] ?? GROUP_COLORS[0]!;
      context.uniform3f(modelColor, color[0], color[1], color[2]);

      context.bindBuffer(context.ARRAY_BUFFER, buffer.positions);
      context.enableVertexAttribArray(modelPosition);
      context.vertexAttribPointer(modelPosition, 3, context.FLOAT, false, 0, 0);
      context.bindBuffer(context.ARRAY_BUFFER, buffer.normals);
      context.enableVertexAttribArray(modelNormal);
      context.vertexAttribPointer(modelNormal, 3, context.FLOAT, false, 0, 0);
      context.drawArrays(context.TRIANGLES, 0, buffer.count);
    }
  }

  return {
    render(model, frame) {
      if (disposed) return;
      if (model !== currentModel) {
        try {
          uploadModel(model);
        } catch {
          return;
        }
      }
      lastFrame = {
        view: { ...frame.view },
        explode: clamp(frame.explode, 0, 1),
      };
      draw();
    },
    resize(cssWidth, cssHeight) {
      if (disposed) return;
      const ratio = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(cssWidth * ratio));
      const height = Math.max(1, Math.round(cssHeight * ratio));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      draw();
    },
    aspect() {
      return Math.max(1, canvas.width) / Math.max(1, canvas.height);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseModel();
      context.deleteProgram(modelProgram);
      context.deleteProgram(lineProgram);
    },
  };
}

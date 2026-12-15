import { useEffect, useRef } from 'react';
import detailedDesktopPlate from './assets/white-dwarf-desktop-detail.webp';
import desktopPlate from './assets/white-dwarf-desktop.webp';
import mobilePlate from './assets/white-dwarf-mobile.webp';
import fragmentSource from './white-dwarf.frag?raw';
import './white-dwarf-scene.css';

const vertexSource = `
  attribute vec2 a_position;

  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const frameIntervalMs = 1000 / 30;
const renderPixelLimit = 1_250_000;
const compactPlate = '(width < 760px)';
const detailedPlate = '(min-width: 1600px), (min-height: 900px), (min-resolution: 1.5dppx)';

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

function createRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) return null;

  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  const triangle = gl.createBuffer();
  const texture = gl.createTexture();
  if (!program || !triangle || !texture || !vertex || !fragment) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    gl.deleteProgram(program);
    gl.deleteBuffer(triangle);
    gl.deleteTexture(texture);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    gl.deleteBuffer(triangle);
    gl.deleteTexture(texture);
    return null;
  }

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'a_position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

  const plateSize = gl.getUniformLocation(program, 'u_plate_size');
  const cropOrigin = gl.getUniformLocation(program, 'u_crop_origin');
  const resolution = gl.getUniformLocation(program, 'u_resolution');
  const viewport = gl.getUniformLocation(program, 'u_viewport');
  const time = gl.getUniformLocation(program, 'u_time');

  return {
    loadPlate(image: HTMLImageElement) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.uniform2f(plateSize, image.naturalWidth, image.naturalHeight);
    },
    resize(width: number, height: number, cropX: number, cropY: number) {
      const scale = Math.min(
        window.devicePixelRatio,
        1.5,
        Math.sqrt(renderPixelLimit / (width * height)),
      );
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(resolution, canvas.width, canvas.height);
      gl.uniform2f(viewport, width, height);
      gl.uniform2f(cropOrigin, cropX, 1 - cropY);
    },
    draw(seconds: number) {
      gl.uniform1f(time, seconds);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteBuffer(triangle);
      gl.deleteProgram(program);
      gl.deleteTexture(texture);
    },
  };
}

export default function WhiteDwarfScene() {
  const sceneRef = useRef<HTMLDivElement>(null);
  const layersRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const plateRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const scene = sceneRef.current;
    const layers = layersRef.current;
    const canvas = canvasRef.current;
    const plate = plateRef.current;
    if (!scene || !layers || !canvas || !plate || !window.WebGLRenderingContext) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let renderer: ReturnType<typeof createRenderer> = null;
    let plateReady = false;
    let visible = true;
    let initializationFrameId = 0;
    let frameId = 0;
    let lastFrame = 0;
    let seconds = 0;

    function cancelFrame() {
      window.cancelAnimationFrame(frameId);
      frameId = 0;
      lastFrame = 0;
    }

    function shouldPlay() {
      return plateReady && visible && !document.hidden && !reducedMotion.matches;
    }

    function drawScene() {
      renderer?.draw(seconds);
      // Move the two layers together without filtering the picture through the canvas.
      const travel = 0.5 * (1 - Math.cos(seconds * 0.2));
      layers!.style.transform = travel ? `scale(${1 / (1 - travel * 0.065)})` : '';
    }

    function drawFrame(now: number) {
      frameId = 0;
      if (!renderer || !shouldPlay()) return;
      const elapsed = lastFrame ? now - lastFrame : frameIntervalMs;
      if (elapsed >= frameIntervalMs - 1) {
        seconds += Math.min(elapsed, 100) / 1000;
        drawScene();
        lastFrame = now;
      }
      frameId = window.requestAnimationFrame(drawFrame);
    }

    function refresh() {
      if (!renderer || !shouldPlay()) {
        cancelFrame();
      } else if (!frameId) {
        frameId = window.requestAnimationFrame(drawFrame);
      }
    }

    function sizeScene() {
      const { width, height } = scene!.getBoundingClientRect();
      if (!renderer || !plateReady || width < 1 || height < 1) return;
      const [x = '50%', y = '50%'] = window.getComputedStyle(plate!).objectPosition.split(' ');
      renderer.resize(width, height, Number.parseFloat(x) / 100, Number.parseFloat(y) / 100);
      drawScene();
      scene!.dataset.renderer = 'webgl';
    }

    function loadPlate() {
      if (!renderer || !plate!.complete || !plate!.naturalWidth) return;
      renderer.loadPlate(plate!);
      plateReady = true;
      sizeScene();
      refresh();
    }

    function startRenderer() {
      window.cancelAnimationFrame(initializationFrameId);
      initializationFrameId = 0;
      renderer = createRenderer(canvas!);
      loadPlate();
    }

    function waitForRestore(event: Event) {
      event.preventDefault();
      cancelFrame();
      renderer = null;
      plateReady = false;
      layers!.style.transform = '';
      scene!.dataset.renderer = 'fallback';
    }

    const resize = new ResizeObserver(sizeScene);
    resize.observe(scene);
    const intersection = new IntersectionObserver(
      ([entry]) => {
        visible = (entry?.intersectionRatio ?? 0) > 0;
        refresh();
      },
      { threshold: 0.001 },
    );
    intersection.observe(scene);
    plate.addEventListener('load', loadPlate);
    canvas.addEventListener('webglcontextlost', waitForRestore);
    canvas.addEventListener('webglcontextrestored', startRenderer);
    document.addEventListener('visibilitychange', refresh);
    reducedMotion.addEventListener('change', refresh);
    initializationFrameId = window.requestAnimationFrame(startRenderer);

    return () => {
      window.cancelAnimationFrame(initializationFrameId);
      cancelFrame();
      resize.disconnect();
      intersection.disconnect();
      plate.removeEventListener('load', loadPlate);
      canvas.removeEventListener('webglcontextlost', waitForRestore);
      canvas.removeEventListener('webglcontextrestored', startRenderer);
      document.removeEventListener('visibilitychange', refresh);
      reducedMotion.removeEventListener('change', refresh);
      renderer?.dispose();
    };
  }, []);

  return (
    <div ref={sceneRef} className="white-dwarf-scene" aria-hidden="true" data-renderer="fallback">
      <div ref={layersRef} className="white-dwarf-scene-layers">
        <picture>
          <source media={compactPlate} srcSet={mobilePlate} />
          <source media={detailedPlate} srcSet={detailedDesktopPlate} />
          <img ref={plateRef} src={desktopPlate} alt="" fetchPriority="high" />
        </picture>
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}

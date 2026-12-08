(() => {
  const frame = document.querySelector(".about-cover-frame");
  const image = frame?.querySelector(".about-cover");
  if (!image) return;

  const maxRipples = 8;
  const lifetime = 0.85;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const init = () => {
    if (!image.naturalWidth) return;

    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
    if (!gl) return;

    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };

    const vertex = compile(gl.VERTEX_SHADER, `
      attribute vec2 a_position;
      varying vec2 v_uv;

      void main() {
        v_uv = vec2(a_position.x + 1.0, 1.0 - a_position.y) * 0.5;
        gl_Position = vec4(a_position, 0.0, 1.0);
      }
    `);
    const fragment = compile(gl.FRAGMENT_SHADER, `
      precision mediump float;

      varying vec2 v_uv;
      uniform sampler2D u_image;
      uniform vec2 u_size;
      uniform vec2 u_crop;
      uniform vec2 u_origin;
      uniform vec4 u_ripples[${maxRipples}];

      void main() {
        vec2 displacement = vec2(0.0);

        for (int i = 0; i < ${maxRipples}; i++) {
          vec4 ripple = u_ripples[i];
          if (ripple.w == 0.0) continue;

          vec2 delta = (v_uv - ripple.xy) * u_size;
          float distanceFromCenter = length(delta);
          float wavefront = distanceFromCenter - ripple.z * 158.0;
          float envelope = exp(-abs(wavefront) * 0.085);
          float fade = max(0.0, 1.0 - ripple.z / ${lifetime});
          float wave = sin(wavefront * 0.24) * envelope * fade;
          displacement += delta / max(distanceFromCenter, 1.0) * wave * ripple.w;
        }

        vec2 uv = (v_uv + displacement / u_size) * u_crop + u_origin;
        gl_FragColor = texture2D(u_image, uv);
      }
    `);
    if (!vertex || !fragment) return;

    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

    gl.useProgram(program);
    const vertices = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } catch {
      return;
    }
    if (gl.getError() !== gl.NO_ERROR) return;

    gl.uniform1i(gl.getUniformLocation(program, "u_image"), 0);
    const size = gl.getUniformLocation(program, "u_size");
    const crop = gl.getUniformLocation(program, "u_crop");
    const origin = gl.getUniformLocation(program, "u_origin");
    const waveUniform = gl.getUniformLocation(program, "u_ripples[0]");

    canvas.className = "about-cover-ripple";
    canvas.setAttribute("aria-hidden", "true");
    canvas.hidden = true;
    frame.appendChild(canvas);

    let waves = [];
    const waveData = new Float32Array(maxRipples * 4);
    let renderFrame = 0;
    let lastMove = -Infinity;

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = frame;
      if (!width || !height) return;

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, width, height);

      // Match the static image's cover crop and 58% vertical object position.
      const ratio = (width / height) / (image.naturalWidth / image.naturalHeight);
      const cropX = Math.min(ratio, 1);
      const cropY = Math.min(1 / ratio, 1);
      gl.uniform2f(crop, cropX, cropY);
      gl.uniform2f(origin, (1 - cropX) * 0.5, (1 - cropY) * 0.58);
    };

    const stop = () => {
      cancelAnimationFrame(renderFrame);
      renderFrame = 0;
      waves = [];
      canvas.hidden = true;
    };

    const render = (now) => {
      waves = waves.filter(wave => now - wave.started < lifetime * 1000);
      if (!waves.length) {
        stop();
        return;
      }

      waveData.fill(0);
      waves.forEach(({ x, y, started, strength }, index) => {
        waveData.set([x, y, Math.max(0, (now - started) / 1000), strength], index * 4);
      });
      gl.uniform4fv(waveUniform, waveData);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      canvas.hidden = false;
      renderFrame = requestAnimationFrame(render);
    };

    const addWave = (event, strength) => {
      if (reducedMotion.matches || gl.isContextLost()) return;

      const { left, top, width, height } = frame.getBoundingClientRect();
      waves.push({
        x: (event.clientX - left) / width,
        y: (event.clientY - top) / height,
        started: performance.now(),
        strength,
      });
      if (waves.length > maxRipples) waves.shift();
      if (!renderFrame) {
        resize();
        renderFrame = requestAnimationFrame(render);
      }
    };

    frame.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse" || event.timeStamp - lastMove < 90) return;
      lastMove = event.timeStamp;
      addWave(event, 10);
    });
    frame.addEventListener("click", (event) => {
      event.stopPropagation();
      addWave(event, 18);
    });
    canvas.addEventListener("webglcontextlost", stop);
    reducedMotion.addEventListener("change", stop);
    window.addEventListener("resize", resize, { passive: true });
  };

  if (image.complete) init();
  else image.addEventListener("load", init, { once: true });
})();

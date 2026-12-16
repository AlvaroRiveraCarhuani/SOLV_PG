// La pestaña de preparación no recibe la respuesta del arranque: si el entorno
// no redirigió a tiempo, ofrece volver al ejercicio en lugar de girar sin fin.
(function () {
  var ESPERA_MS = 90000;

  // --- Tema y color institucional ------------------------------------------
  // Mismo criterio que ThemeService: la preferencia guardada manda; si no hay
  // preferencia, el CSS sigue la del sistema con prefers-color-scheme.
  function aplicarTema() {
    var preferencia = 'system';
    try {
      var guardada = window.localStorage.getItem('solv_theme_preference');
      if (guardada === 'light' || guardada === 'dark' || guardada === 'system') {
        preferencia = guardada;
      }
    } catch (e) {
      // Sin acceso a almacenamiento: queda la preferencia del sistema.
    }
    var root = document.documentElement;
    if (preferencia === 'system') {
      root.removeAttribute('data-theme');
    } else {
      root.setAttribute('data-theme', preferencia);
    }
  }

  // Mismo cálculo que TenantService: el color del tenant se inyecta como canales HSL.
  function hexAHsl(hex) {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex || '')) return null;
    var r = parseInt(hex.substring(1, 3), 16) / 255;
    var g = parseInt(hex.substring(3, 5), 16) / 255;
    var b = parseInt(hex.substring(5, 7), 16) / 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var h = 0;
    var s = 0;
    var l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return {
      h: String(Math.round(h * 360)),
      s: Math.round(s * 100) + '%',
      l: Math.round(l * 100) + '%',
    };
  }

  function aplicarColorTenant(hex) {
    var hsl = hexAHsl(hex);
    if (!hsl) return;
    var style = document.documentElement.style;
    style.setProperty('--tenant-primary-h', hsl.h);
    style.setProperty('--tenant-primary-s', hsl.s);
    style.setProperty('--tenant-primary-l', hsl.l);
  }

  // Mismo slug que resuelve TenantService: query ?tenant=/?slug= o subdominio.
  function slugActual() {
    var params = new URLSearchParams(window.location.search);
    var consulta = params.get('tenant') || params.get('slug');
    if (consulta) return consulta.trim().toLowerCase();
    var host = window.location.hostname;
    var esIP = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(host);
    if (host && host !== 'localhost' && host !== '127.0.0.1' && !esIP) {
      var partes = host.split('.');
      if (partes.length >= 2) {
        var primero = partes[0].toLowerCase();
        if (primero !== 'solv' && primero !== 'www') return primero;
      }
    }
    return '';
  }

  function cargarColorTenant() {
    var slug = slugActual();
    try {
      var crudo = window.sessionStorage.getItem('solv_tenant_config_' + slug);
      if (crudo) aplicarColorTenant(JSON.parse(crudo).tenant_primary_color);
    } catch (e) {
      // La caché es opcional: el color por defecto sigue siendo el azul SOLV.
    }
    if (typeof window.fetch !== 'function') return;
    var url = '/api/v1/config/public' + (slug ? '?slug=' + encodeURIComponent(slug) : '');
    window
      .fetch(url, { headers: { Accept: 'application/json' } })
      .then(function (respuesta) {
        return respuesta.ok ? respuesta.json() : null;
      })
      .then(function (config) {
        if (config && config.tenant_primary_color) aplicarColorTenant(config.tenant_primary_color);
      })
      .catch(function () {
        // Sin red se conserva el color por defecto.
      });
  }

  aplicarTema();
  cargarColorTenant();

  // --- Espera y regreso -----------------------------------------------------
  var rueda = document.getElementById('rueda');
  var anillo = document.getElementById('anillo');
  var progreso = document.getElementById('progreso');
  var titulo = document.getElementById('titulo');
  var detalle = document.getElementById('detalle');
  var volver = document.getElementById('volver');
  var enlace = document.getElementById('volver-enlace');

  // Solo rutas internas: el parámetro no puede llevar a otro sitio.
  var parametro = new URLSearchParams(window.location.search).get('volver') || '';
  enlace.setAttribute('href', /^\/(?![/\\])/.test(parametro) ? parametro : '/student');

  window.setTimeout(function () {
    rueda.hidden = true;
    if (anillo) anillo.hidden = true;
    if (progreso) progreso.hidden = true;
    titulo.textContent = 'El entorno no terminó de abrirse';
    detalle.textContent =
      'Puede que el arranque haya fallado. Volvé a la página del ejercicio para ver el aviso y probar de nuevo.';
    volver.hidden = false;
  }, ESPERA_MS);
})();

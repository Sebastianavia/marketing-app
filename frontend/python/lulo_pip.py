"""Instalador de paquetes de Python para los Claude de Lulo (y la propia app).

Uso:  <python> lulo_pip.py paquete [paquete==1.2 …] [opciones de pip]
      <python> lulo_pip.py --aparte NOMBRE paquete …   (carpeta aislada, sin tocar la compartida)

Por qué existe: varios Claude del mismo lote instalan a la vez en la MISMA carpeta
(<herramientas>/py). `pip --target` no ve lo ya instalado, así que un paquete nuevo puede traer otra
versión de protobuf/numpy y romper MediaPipe (detección de cara, recorte de persona) a los demás.
Este instalador:
  1. espera su turno (candado: una instalación a la vez en este PC);
  2. fija las versiones de los paquetes que usan los scripts de la app (protobuf, numpy, mediapipe,
     opencv, scipy, pillow) con un archivo de restricciones de pip;
  3. limpia las carpetas *.dist-info repetidas que deja pip --target.
Si un paquete exige otra versión de un paquete protegido, pip falla y se explica cómo seguir.
Solo biblioteca estándar; vale para Python 3.8+ en macOS, Linux y Windows.
"""
import os
import re
import shutil
import subprocess
import sys
import time

PROTEGIDOS = {
    # distribución -> módulo para saber qué versión se importa de verdad si hay dos dist-info
    'protobuf': 'google.protobuf',
    'numpy': 'numpy',
    'mediapipe': 'mediapipe',
    'opencv-python-headless': 'cv2',
    'opencv-contrib-python': 'cv2',
    'opencv-python': 'cv2',
    'scipy': 'scipy',
    'pillow': 'PIL',
}

DIST_RE = re.compile(r'^(.+?)-([^-]+)\.dist-info$')


def norm(name):
    return re.sub(r'[-_.]+', '-', name).lower()


def tools_dir():
    d = os.environ.get('LULO_HERRAMIENTAS')
    if d:
        return d
    base = os.environ.get('LULO_DATA_DIR')
    if not base:
        if os.name == 'nt' and os.environ.get('APPDATA'):
            base = os.path.join(os.environ['APPDATA'], 'LuloStudio')
        else:
            base = os.path.join(os.path.expanduser('~'), '.lulo-studio')
    return os.path.join(base, 'claude-herramientas')


def py_dirs(root):
    try:
        names = sorted(n for n in os.listdir(root) if re.match(r'^py\d*$', n))
    except OSError:
        names = []
    return [os.path.join(root, n) for n in names if os.path.isdir(os.path.join(root, n))]


class Candado:
    """Candado entre procesos con un archivo (fcntl en macOS/Linux, msvcrt en Windows)."""

    def __init__(self, path):
        self.path = path
        self.f = None

    def __enter__(self):
        self.f = open(self.path, 'a+')
        aviso = False
        while True:
            try:
                if os.name == 'nt':
                    import msvcrt
                    self.f.seek(0)
                    msvcrt.locking(self.f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(self.f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self
            except (OSError, IOError):
                if not aviso:
                    print('Otra instalación está en curso en este PC; espero mi turno…', flush=True)
                    aviso = True
                time.sleep(2)

    def __exit__(self, *exc):
        try:
            if os.name == 'nt':
                import msvcrt
                self.f.seek(0)
                msvcrt.locking(self.f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.f.fileno(), fcntl.LOCK_UN)
        finally:
            self.f.close()


def dists(dirs):
    """{nombre normalizado: [(versión, ruta dist-info, carpeta)]}"""
    out = {}
    for d in dirs:
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            m = DIST_RE.match(n)
            if m:
                out.setdefault(norm(m.group(1)), []).append((m.group(2), os.path.join(d, n), d))
    return out


def imported_version(module, dirs):
    """Versión que se importa de verdad con esas carpetas en PYTHONPATH (en un proceso aparte)."""
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join(dirs)
    try:
        r = subprocess.run(
            [sys.executable, '-c', 'import %s as m; print(getattr(m, "__version__", ""))' % module],
            env=env, capture_output=True, text=True, timeout=120,
        )
        return r.stdout.strip().splitlines()[-1] if r.returncode == 0 and r.stdout.strip() else None
    except Exception:
        return None


def clean_duplicates(target):
    """Deja una sola *.dist-info por paquete en la carpeta (la que coincide con lo instalado)."""
    found = dists([target])
    for name, items in found.items():
        if len(items) < 2:
            continue
        keep = None
        mod = PROTEGIDOS.get(name)
        if mod:
            v = imported_version(mod, [target])
            keep = next((it for it in items if it[0] == v), None)
        if keep is None:
            keep = max(items, key=lambda it: os.path.getmtime(it[1]))
        for it in items:
            if it is not keep:
                shutil.rmtree(it[1], ignore_errors=True)
                print('Limpieza: quito %s %s (repetido; queda %s)' % (name, it[0], keep[0]))


def pins(dirs):
    found = dists(dirs)
    lines = []
    for name, mod in PROTEGIDOS.items():
        items = found.get(name)
        if not items:
            continue
        versions = sorted(set(it[0] for it in items))
        v = versions[0] if len(versions) == 1 else imported_version(mod, dirs)
        if v:
            lines.append('%s==%s' % (name, v))
    return lines


def main(argv):
    if not argv or argv[0] in ('-h', '--help'):
        print(__doc__)
        return 0
    root = os.path.abspath(tools_dir())
    os.makedirs(root, exist_ok=True)
    aparte = None
    if argv[0] == '--aparte':
        if len(argv) < 3:
            print('Uso: lulo_pip.py --aparte NOMBRE paquete …')
            return 2
        aparte = re.sub(r'[^A-Za-z0-9_-]+', '-', argv[1]).strip('-') or 'aparte'
        argv = argv[2:]
    shared = os.path.join(root, 'py')
    target = os.path.join(root, 'aparte', aparte) if aparte else shared
    os.makedirs(target, exist_ok=True)

    with Candado(os.path.join(root, '.instalando.lock')):
        dirs = py_dirs(root) or [shared]
        cmd = [sys.executable, '-m', 'pip', 'install', '--upgrade', '--target', target]
        constraints = None
        if not aparte:
            clean_duplicates(shared)
            fixed = pins(dirs)
            if fixed:
                constraints = os.path.join(root, 'restricciones-pip.txt')
                with open(constraints, 'w') as f:
                    f.write('# Versiones que usan los scripts de Lulo: no se cambian (lulo_pip.py)\n')
                    f.write('\n'.join(fixed) + '\n')
                cmd += ['-c', constraints]
                print('Protegidos: ' + ', '.join(fixed), flush=True)
        r = subprocess.run(cmd + argv)
        if not aparte:
            clean_duplicates(shared)
        if r.returncode != 0 and constraints:
            print(
                '\nNo se pudo instalar sin cambiar un paquete protegido (o el paquete no existe).\n'
                'Los protegidos los usan los scripts de la app (cara, recorte de persona) y otros\n'
                'Claude que trabajan a la vez: NO los cambies. Opciones:\n'
                '  - una versión compatible del paquete: lulo_pip.py "paquete==x.y"\n'
                '  - instalarlo aparte: lulo_pip.py --aparte NOMBRE paquete, y usarlo solo en ese\n'
                '    comando con PYTHONPATH="%s"' % os.path.join(root, 'aparte', 'NOMBRE')
            )
        return r.returncode


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

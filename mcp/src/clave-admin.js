// Define o cambia la contraseña del administrador local de la web.
// Uso, desde la carpeta del docker-compose.yml: docker compose run --rm mcp node src/clave-admin.js
// La contraseña se pide sin mostrarla y se guarda solo su hash en /data/admin-local.json.
import { AdminLocal } from './adminLocal.js';

function pedirOculto(pregunta) {
  return new Promise((resolver, rechazar) => {
    const entrada = process.stdin;
    if (!entrada.isTTY) {
      rechazar(new Error('Hace falta una terminal: corré el comando sin -T y sin redirecciones.'));
      return;
    }
    process.stdout.write(pregunta);
    entrada.setRawMode(true);
    entrada.resume();
    entrada.setEncoding('utf8');
    let valor = '';
    const alRecibir = (trozo) => {
      for (const c of trozo) {
        if (c === '\r' || c === '\n') {
          entrada.setRawMode(false);
          entrada.pause();
          entrada.off('data', alRecibir);
          process.stdout.write('\n');
          resolver(valor);
          return;
        }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (c === '\u007f' || c === '\b') { valor = valor.slice(0, -1); continue; }
        valor += c;
      }
    };
    entrada.on('data', alRecibir);
  });
}

const admin = new AdminLocal({
  archivo: process.env.ADMIN_LOCAL_FILE || '/data/admin-local.json',
  usuario: process.env.ADMIN_LOCAL_USUARIO || 'saber-admin',
});

try {
  console.log(`Contraseña del administrador local "${admin.usuario}" (mínimo 12 caracteres).`);
  const clave = await pedirOculto('Nueva contraseña: ');
  if (clave.length < 12) throw new Error('Tiene que tener al menos 12 caracteres.');
  const repetida = await pedirOculto('Repetila: ');
  if (clave !== repetida) throw new Error('No coinciden.');
  admin.guardar(clave);
  console.log(`Listo: guardada en ${admin.archivo} (solo el hash). Ya podés entrar a la web como "${admin.usuario}".`);
  process.exit(0);
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}

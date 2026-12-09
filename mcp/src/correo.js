// Correo del autor de los commits en kb cuando el usuario no tiene uno cargado: <id>@CORREO_DOMINIO.
export const correoDe = (usuario) => usuario.email
  || `${usuario.id || usuario.nombre}@${process.env.CORREO_DOMINIO || 'saber.local'}`;

# many-chat-playin

Bot propio para Instagram: cuando alguien comenta una palabra clave, recibe un DM con un botón y, si querés, una respuesta pública. Usa la API oficial de Meta y corre en Cloudflare.

**Para ponerlo en marcha:** [docs/CONFIGURAR.md](docs/CONFIGURAR.md)

## Cómo funciona

1. Meta avisa de cada comentario. Se comprueba la firma y se descarta lo que no venga de Meta.
2. Si coincide con una campaña activa, entra en la cola. La base impide mandar más de un DM por persona y campaña.
3. Se envía el DM y después la respuesta pública. Si Meta está saturado, espera y reintenta hasta 7 días.
4. Cada 3 minutos se releen los comentarios recientes, por si faltó algún aviso.

## Límites

- Meta permite un solo DM por comentario. El bot todavía no contesta lo que la persona responda.
- Manda hasta 700 DMs por hora (Meta permite 750), en tandas de 15.
- La relectura cubre 10 posts como máximo.
- El contador de clics es aproximado: incluye aperturas repetidas y vistas previas automáticas.
- Los comentarios se borran a los 90 días. Después, la misma persona puede recibir la campaña otra vez.
- El acceso a Instagram se guarda en la base privada de tu cuenta de Cloudflare. No le des acceso a esa cuenta a nadie que no deba publicar o leer mensajes por vos.

## Desarrollo

```bash
npm ci
npm test
npm run typecheck
cp .dev.vars.example .dev.vars   # completar
npm run db:local
npm run dev
```

El panel sigue el estilo de Playin Admin: los colores y formas están en `public/panel.css`. Incluye la tipografía Geist (licencia OFL) e íconos de Phosphor (MIT).

El programa publicado no usa librerías de terceros. Las de `package.json` son herramientas de desarrollo, y `.npmrc` les impide ejecutar scripts al instalarse.

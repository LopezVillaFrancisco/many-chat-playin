# Poner el bot en marcha

Hace falta una cuenta de Instagram **profesional** (empresa o creador), una cuenta de Facebook, una de [Cloudflare](https://dash.cloudflare.com/sign-up) y [Node.js](https://nodejs.org) 22.18 o más nuevo.

> Los nombres de los menús de Meta cambian seguido. Los pasos de la parte 2 salen de guías de terceros, no se pudieron comprobar en la web de Meta. Si un nombre no coincide, buscá el más parecido en la misma página.

**Las claves no se comparten ni se suben a GitHub.** Se escriben solo cuando la terminal las pide.

## 1. Publicar el programa en Cloudflare

```bash
git clone https://github.com/LopezVillaFrancisco/many-chat-playin
cd many-chat-playin
npm ci
npx wrangler login
npx wrangler d1 create many-chat-playin
```

El último comando muestra un `database_id`. Copialo en `wrangler.jsonc`, en lugar de los ceros. Si pregunta si querés que lo agregue solo, respondé que no.

```bash
npm run db:remote
npm run deploy
```

Al final aparece tu dirección, parecida a `https://many-chat-playin.TU-NOMBRE.workers.dev`. Abajo se la llama `TU-DIRECCION`.

Ahora la contraseña del panel. Inventá una de 16 caracteres o más:

```bash
npx wrangler secret put ADMIN_PASSWORD
```

## 2. Crear la app de Meta

1. En [business.facebook.com/settings](https://business.facebook.com/settings), revisá que tu Instagram esté en el portfolio y **vinculado a una página de Facebook** (Cuentas → Cuentas de Instagram → Activos conectados). Si no tenés página, creá una: puede estar vacía.
2. En [developers.facebook.com/apps](https://developers.facebook.com/apps), creá una app con el caso de uso **Manage messaging & content on Instagram** y elegí ese portfolio.
3. En **Use cases → Customize → Permissions and features**, agregá `business_management` y `pages_show_list`.
4. En **API setup with Unified login**, creá una configuración desde la plantilla. Anotá el **Configuration ID**.
5. En la misma página, registrá la dirección de regreso: `TU-DIRECCION/auth/callback`
6. En **Facebook Login for Business → Configurations → Edit**:
   - Activos: **Pages** sí, **Ad accounts** no.
   - Permisos: `business_management`, `pages_show_list`, `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`. Si aparece `pages_messaging`, marcalo también.
7. En **App settings → Basic**, completá y guardá:
   - Dominio: tu dirección sin `https://`
   - Privacidad: `TU-DIRECCION/privacy`
   - Términos: `TU-DIRECCION/terms`
   - Borrado de datos: `TU-DIRECCION/data-deletion`
   - Una categoría
   - Anotá el **App ID** y el **App secret**.
8. En **App roles → Roles**, agregá tu cuenta como **Instagram tester**. Después aceptá la invitación en Instagram: Configuración → Permisos de sitios web → Apps y sitios web → Invitaciones de tester.
9. Tocá **Publish**. Sin publicar, Meta solo avisa de comentarios de personas con un rol en la app.

## 3. Unir las dos partes

En `wrangler.jsonc`, completá `META_APP_ID`, `META_CONFIG_ID` e `IG_USERNAME` (sin @). `CONTACT_EMAIL` es opcional: si lo ponés, se ve en la página pública de privacidad.

```bash
npx wrangler secret put META_APP_SECRET
npx wrangler secret put META_VERIFY_TOKEN
npm run deploy
```

`META_APP_SECRET` es el App secret del paso 7. `META_VERIFY_TOKEN` es un texto largo que inventás vos.

Abrí `TU-DIRECCION/admin`, entrá y tocá **Conectar Instagram**. Elegí el portfolio, **la página** y la cuenta. El bot configura solo los avisos de Meta.

## 4. Probar antes de usarlo en serio

1. Creá una campaña con una palabra rara, por ejemplo `prueba123`.
2. Comentala **desde otra cuenta que no tenga ningún rol en la app**.
3. En segundos tiene que llegar el DM y el comentario tiene que figurar como "DM enviado".

| Qué pasa | Qué revisar |
| --- | --- |
| No llega ningún aviso, ni siquiera desde una cuenta con rol | La invitación de tester y el cartel rojo del panel |
| Llega desde una cuenta con rol, pero no desde otra | Que la app esté publicada. Si lo está, probablemente Meta pida App Review |
| El comentario figura como "Falló" o "En cola" | El motivo está al lado, en el panel |
| "Los avisos no quedaron activados" | Volvé a conectar. Si sigue, en Meta configurá a mano el webhook: `TU-DIRECCION/webhook`, tu `META_VERIFY_TOKEN` y el campo `comments` |

Si usás ManyChat en la misma cuenta, no pongas la misma palabra clave en los dos.

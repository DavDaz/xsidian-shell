# xsidian-cli

Un agente de desarrollo mínimo para la terminal. Entiende tu código, te propone opciones y no toca nada hasta que tú decides.

> **Estado: en desarrollo.** Todavía no hay una versión publicada. Este README describe la etapa 1; consulta la [hoja de ruta](#hoja-de-ruta) para ver qué falta.

```bash
xsidian "agregar una pantalla de presupuestos"
```

## Por qué existe

Herramientas como Claude Code o gentle-shell cubren el trabajo pesado. xsidian es la versión de bolsillo: pequeña, fácil de llevar a cualquier máquina y con un flujo que se puede leer completo en un solo archivo.

**El flujo lo controla el código, no el prompt.** Las fases, los permisos, los límites y las aprobaciones son TypeScript normal. El modelo solo trabaja dentro de cada fase.

## Cómo funciona

```
pedido
  → clasificar     ¿frontend, backend o ambos?
  → revisar        de 1 a 3 reviewers leen el código existente
  → proponer       3 opciones con enfoques distintos
  → tú eliges      o pides cambios, o cancelas
  → tarea.md       lo que se va a hacer, listo para editar
```

En la etapa 1, xsidian solo lee tu código. Lo único que escribe es su carpeta `.xsidian/`.

## Requisitos

- Node.js 22 o superior
- Git
- Acceso a un modelo, por ejemplo con una clave de Anthropic o un perfil de AWS con Bedrock

## Instalación para desarrollo

```bash
git clone <url-del-repositorio>
cd xsidian-cli
npm install
npm run build
npm link
```

## Uso

1. Configura las credenciales de tu proveedor:

   ```bash
   export ANTHROPIC_API_KEY="..."
   ```

2. Crea `xsidian.config.json` en la raíz del proyecto donde vas a trabajar.

3. Agrega `.xsidian/` al `.gitignore` de ese proyecto.

4. Desde esa carpeta, describe lo que necesitas:

   ```bash
   xsidian "agregar una pantalla de presupuestos"
   ```

## Configuración

```json
{
  "modelos": {
    "clasificar": "proveedor/modelo-economico",
    "revisar": "proveedor/modelo-economico",
    "proponer": "proveedor/modelo-capaz",
    "trabajar": "proveedor/modelo-capaz"
  },
  "verificar": ["npm run lint", "npm test"],
  "limites": { "turnosRevisar": 15, "turnosTrabajar": 40 }
}
```

| Campo | Para qué sirve |
|---|---|
| `modelos` | Modelo de cada fase, con el formato `proveedor/nombre` |
| `verificar` | Comandos que comprueban el resultado (etapa 2) |
| `limites` | Máximo de turnos del modelo por fase |

No pongas credenciales en este archivo.

## Archivos que genera

```
.xsidian/tareas/<id>/
  hallazgos.json     lo que encontraron los reviewers
  propuestas.json    las 3 opciones
  tarea.md           la opción elegida, lista para trabajar
```

## Seguridad y privacidad

- Los agentes solo leen archivos dentro del proyecto, y nunca `.env` ni claves.
- **El código que leen se envía al proveedor del modelo que configures.** No lo uses en repositorios donde eso no esté permitido.
- En la etapa 2, cada comando de shell pedirá tu aprobación. Un comando aprobado corre con tus permisos.
- xsidian nunca hace commit ni push.

## Hoja de ruta

- [ ] **Etapa 1: revisar y proponer.** Del pedido a una `tarea.md` aprobada.
- [ ] **Etapa 2: worker.** Implementa la tarea en una rama nueva y corre las verificaciones, con 3 intentos como máximo.
- [ ] **Etapa 3: canvas.** Muestra las 3 opciones de una pantalla como páginas HTML con el estilo real del proyecto.

El detalle está en [PLAN-CLI.md](PLAN-CLI.md).

## Desarrollo

```bash
npm test
npm run build
```

Los tests usan un modelo falso, así que no gastan tokens.

Construido con TypeScript y [Strands](https://github.com/strands-agents/harness-sdk). Flujo inspirado en [gentle-shell](https://github.com/Gentleman-Programming/gentle-shell).

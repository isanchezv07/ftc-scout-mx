# FTC Scout MX

Aplicación web construida con **Astro** y **Tailwind CSS** para consultar eventos de **FIRST Tech Challenge (FTC)**, explorar información de eventos por código (`/event/[code]`) y generar predicciones de encuentros mediante el endpoint `/api/predict`.

- **Sitio en producción:** [ftc-scout-mx.vercel.app](https://ftc-scout-mx.vercel.app/)

---

## Características principales

- **Vista principal (`/`):** Acceso rápido a eventos y herramientas de scouting para FIRST Tech Challenge.
- **Detalle por evento (`/event/[code]`):** Ruta dinámica para consultar información específica de un evento a partir de su código (`[code]`).
- **Endpoint de predicción (`/api/predict`):** API del lado del servidor para procesar datos y estimar resultados de matches usando los módulos de análisis y modelado.

---

## Estructura del proyecto

```text
├── public/
│   ├── favicon.ico
│   └── favicon.svg
├── src/
│   ├── layouts/
│   │   └── Layout.astro
│   ├── lib/
│   │   ├── ftc.ts
│   │   └── predict/
│   │       ├── analysis.ts
│   │       ├── ftc.ts
│   │       ├── match-predictor.ts
│   │       ├── model.ts
│   │       └── types.ts
│   ├── pages/
│   │   ├── api/
│   │   │   └── predict.ts
│   │   ├── event/
│   │   │   └── [code].astro
│   │   └── index.astro
│   └── styles/
│       └── global.css
├── astro.config.mjs
├── package.json
└── tsconfig.json
```

---

## Requisitos previos

- **Node.js** (versión LTS recomendada)
- **npm** (o tu gestor de paquetes preferido)
- Variables de entorno necesarias si tu integración con la API de FTC o servicios externos las requiere (por ejemplo, en un archivo `.env`).

---

## Instalación y ejecución local

1. **Clona el repositorio e instala dependencias:**
   ```bash
   git clone <URL_DE_TU_REPOSITORIO>
   cd <CARPETA_DEL_PROYECTO>
   npm install
   ```

2. **Configura variables de entorno (si aplica):**
   Crea un archivo `.env` en la raíz con las credenciales o claves requeridas por `src/lib/ftc.ts` o `src/pages/api/predict.ts`.

3. **Inicia el servidor de desarrollo:**
   ```bash
   npm run dev
   ```

4. **Compila para producción y previsualiza:**
   ```bash
   npm run build
   npm run preview
   ```

---

## Aviso

Proyecto enfocado en scouting y análisis de encuentros para **FIRST Tech Challenge**. Verifica los datos oficiales del evento antes de tomar decisiones estratégicas en competencia.
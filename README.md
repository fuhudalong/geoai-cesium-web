# GeoAI Cesium Web（前端零黑盒学习台）

这是一个**故意写得很薄、没有封装过度**的 Vue 3 + TypeScript + Vite + CesiumJS 学习项目，用来配合 `springai-learning-lab` 后端学习。

## 1. 启动步骤

1. 先启动后端 `springai-learning-lab`（端口 `8080`），确保 `OPENAI_API_KEY` 已设置。
2. 在本目录下安装依赖并启动前端：
   ```powershell
   pnpm install
   pnpm dev
   ```
3. 浏览器打开 `http://localhost:5173`。

## 2. 按这个顺序读代码（15 分钟读完整个项目）

1. `index.html` → 找到 `<div id="app">`
2. `src/main.ts` → 看 Vue 怎么把 `App.vue` 挂载上去
3. `src/types/geo.ts` → 看前后端约定的 `MapAction` 数据结构（对应后端 `MapAction.java`）
4. `src/api/geoApi.ts` → 看浏览器怎么用 `fetch` 调后端（经由 `vite.config.ts` 代理避开跨域）
5. `src/map/cesiumViewer.ts` → 看 Cesium 怎么脱离 Vue 独立初始化、飞行、打点、清空
6. `src/App.vue` → 把上面 3 个文件串成页面交互闭环

## 3. 脱离 AI 自己排查问题的 4 板斧（F12 开发者工具）

1. **页面白屏 / 地球不出来**：
   - 打开 **Console（控制台）**，看有没有红色报错。
   - 检查右侧 `.map-container` 在 **Elements（元素）** 里有没有非零宽高（`width > 0` 且 `height > 0`）。
2. **点发送没反应 / 报错**：
   - 打开 **Network（网络）** → 过滤 `Fetch/XHR` → 点击 `command` 请求：
     - 状态码 `404`：代理或 URL 写错。
     - 状态码 `500`：后端 Java 报错，看 IDEA 控制台堆栈。
     - 状态码 `CORS`：请求没走 `/api` 代理，而是直连了 `http://localhost:8080`。
3. **地球是纯蓝球 / 瓦片不加载**：
   - 在 **Network** 里看图片请求（`.tile` 或 `MapServer/tile/...`）是不是超时或 403，切换为天地图或本地离线瓦片即可。
4. **不确定变量值 / 执行顺序**：
   - 在 `executeMapAction` 或 `handleSend` 里加一句 `debugger;` 或用 **Sources** 面板打断点，按 F10 单步跟。

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import cesium from 'vite-plugin-cesium'

/**
 * Vite 配置文件：只干两件最核心的事
 * 1. cesium() 插件：自动把 Cesium 的静态资源（Workers/Assets/Widgets）复制到构建目录，
 *    否则浏览器控制台会报 404 找不到 WebWorker。
 * 2. server.proxy：开发环境下，把前端发给 /api/... 的请求转发给本地 Spring Boot（8080端口），
 *    从根本上避开浏览器“跨域（CORS）”报错。
 */
export default defineConfig({
  plugins: [vue(), cesium()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        timeout: 600_000,
        proxyTimeout: 600_000,
      },
    },
  },
})

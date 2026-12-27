import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import App from './App.vue'

// 启用 Element Plus / Element-Plus-X 原生暗黑主题，与右侧三维地球视觉统一
document.documentElement.classList.add('dark')

const app = createApp(App)
app.use(ElementPlus)
app.mount('#app')

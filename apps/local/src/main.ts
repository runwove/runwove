import { createApp } from 'vue'
import 'virtual:uno.css'
import './style.css'

const page = location.pathname === '/view'
  ? import('./View.vue')
  : location.pathname === '/connection'
    ? import('./Connection.vue')
    : import('./App.vue')
void page.then(({ default: App }) => createApp(App).mount('#app'))

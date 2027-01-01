import { createApp } from 'vue'
import 'virtual:uno.css'
import './style.css'

function page() {
  switch (location.pathname) {
    case '/approval': return import('./Approval.vue')
    case '/view': return import('./View.vue')
    case '/connection': return import('./Connection.vue')
    default: return import('./App.vue')
  }
}

void page().then(({ default: App }) => createApp(App).mount('#app'))

import { createApp } from 'vue'
import App from './App.vue'
import './styles/main.css'

import DocsView from './views/DocsView.vue'

createApp(location.pathname === '/docs' ? DocsView : App).mount('#app')

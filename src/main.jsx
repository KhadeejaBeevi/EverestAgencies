import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
//import './index.css'
import App from './App.jsx'
import { AuthProvider } from "./AuthContext";
// App-wide photo viewer used by openImageViewer() (KSEB Invoices etc.)
import GlobalImageViewer from './components/ImageZoomViewer/GlobalImageViewer.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
     <AuthProvider>

    <App />
    <GlobalImageViewer />

  </AuthProvider>
  </StrictMode>,
)

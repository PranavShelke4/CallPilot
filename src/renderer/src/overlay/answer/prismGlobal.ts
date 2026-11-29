// prismjs/components/* register languages on a global `Prism`: point it at
// prism-react-renderer's instance before they load.
import { Prism } from 'prism-react-renderer'

;(globalThis as unknown as { Prism: typeof Prism }).Prism = Prism

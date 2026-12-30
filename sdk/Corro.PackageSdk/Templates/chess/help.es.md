# Ajedrez inicial

Ajedrez estándar para dos jugadores, o para uno contra un bot. Las blancas mueven primero y gana quien da jaque mate. Al capturar, tu pieza ocupa la casilla de la pieza rival, y solo se ofrecen jugadas legales.

El anfitrión decide quién juega con blancas: por sorteo, él mismo o su rival.

## Jugadas especiales y tablas

- **Enroque**: mueve el rey dos casillas hacia una torre que no se haya movido.
- **Coronación**: el peón que llega al otro extremo se convierte en dama, torre, alfil o caballo.
- **Captura al paso**: captura un peón que acaba de avanzar dos casillas y ha quedado junto al tuyo.
- El rey ahogado, una posición que aparece tres veces, cincuenta jugadas de cada uno sin capturas ni movimientos de peón, y la falta de piezas para dar mate terminan la partida en tablas por sí solos. Los jugadores también pueden acordarlas.

Salir de la partida equivale a rendirse.

El anfitrión también puede elegir un reloj. Arranca cuando cada jugador ha hecho una jugada, y quien se queda sin tiempo pierde, salvo que a su rival no le queden piezas suficientes para dar mate: entonces son tablas. **T** dice cuánto tiempo le queda a cada uno.

## Jugar contra un bot

Añade un bot en la silla libre y elige su nivel en puntos ELO, de 400 a 3190. Por debajo de 1320 el nivel es solo una aproximación.

## Cómo jugar con lector de pantalla

Las flechas recorren las 64 casillas, y cada una dice su pieza y su nombre. Pulsa **Intro** o **Espacio** sobre una pieza para levantarla, y otra vez sobre el destino para jugarla; **Escape** la devuelve a su sitio. **D** salta entre sus destinos legales, **G** permite escribir una jugada, **L** repite la última y **S** lee el estado de tu bando. **V** abre un resumen del tablero, **R** lee la fila en la que estás y los números del **1** al **8** leen cualquier fila. **A** dice hasta dónde llega una pieza, **Shift+L** qué líneas ha cambiado la última jugada y **E** va a la pieza que acabas de oír. **O** y después la letra de una pieza va a ella. En una pantalla táctil, mantén pulsada una casilla para abrir su menú. Cada jugada se anuncia con su pieza y las dos casillas.

## Ayuda

- **F1** abre esta guía.
- **Ctrl+F1** muestra todos los atajos.
- **Ctrl+Shift+F1** lee las reglas de esta partida.
- **Ctrl+F6** recorre las zonas del juego.
- **Ctrl+Shift+R** abre el chat.

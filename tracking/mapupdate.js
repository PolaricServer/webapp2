/*
 Map browser based on OpenLayers. Tracking.
 Websocket connection with Polaric Server backend.

 Copyright (C) 2017-2025 Øyvind Hanssen, LA7ECA, ohanssen@acm.org

 This program is free software: you can redistribute it and/or modify
 it under the terms of the GNU Affero General Public License as published
 by the Free Software Foundation, either version 3 of the License, or
 (at your option) any later version.

 This program is distributed in the hope that it will be useful,
 but WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 GNU Affero General Public License for more details.

 You should have received a copy of the GNU Affero General Public License
 along with this program. If not, see <http://www.gnu.org/licenses/>.
*/




var pol = window.pol;
/**
 * Websocket connection to server for updating tracking-info.
 */

pol.tracking.MapUpdate = class {

    constructor(server) {
        const t = this;
        t.suspend = false;
        t.retry = -1;
        t.cretry = 0;
        t.server = server;
        t.kalive = null;
        t.closed = false;
        t.websocket = null;
        t.attempt = 0;
            /* Identifies the latest connection attempt. Used to discard attempts that
             * have been superseded by a newer one (see open() and reconnect()) */

        t.firstopen = true;
        t.onopen = null;
        t.onclose = null;
        t.subscriber = null;
        /* Should be a (callback function).
         * We may have an array of subscribers instead?
         */

        t.open();

        t.timer = setInterval ( ()=> {
            if (t.retry==0)
                t.open();

            else if (t.retry > 0)
                t.retry--;
        }, 5000)
    }



    /**
     * Start a new connection attempt. Any existing socket and any attempt still
     * in progress is superseded (and silently dropped).
     */
    open() {
        const t = this;
        if (t.closed)
            return;

        const attempt = ++t.attempt;
        t.retry = -1;
        t.detach();

        let url = t.server.wsurl;
        url += 'jmapdata';
        console.log("Opening Websocket. URL: "+url);

        t.server.genAuthString(null).then( x => {
            /* Closed, or superseded by a newer attempt (see reconnect()) */
            if (t.closed || attempt != t.attempt)
                return;

            const ws = new WebSocket(url
               + (t.server.phone ? "?_MOBILE_" + (x==null ? "" : "&"+x)
                                 : (x==null ? "" : "?"+x) )
            );
            t.websocket = ws;
            let ended = false;


            /* Socket connected handler */
            ws.onopen = function() {
                console.log("Connected to server (for tracking overlay).");
                $("#warnmode").addClass("warn_hidden");
                if (t.onopen != null )
                    t.onopen();
                t.firstopen = false;
                t.retry = -1;  t.cretry = 0;
                if (t.kalive!=null)
                    clearInterval(t.kalive);
                t.reportLayer(CONFIG.mb.baseLayerName);
                t.kalive = setInterval(()=> t.send("****"), 120000);
            };


            /** Incoming message on socket */
            ws.onmessage = function(evt) {
                if ((!t.suspend) && t.subscriber != null) {
                    try {
                        t.subscriber(JSON.parse(evt.data));
                    }
                    catch (err) {
                        console.warn("Cannot parse data from server: ", evt.data);
                    }
                }
            };


            /* Socket close handler. Retry connection. */
            ws.onclose = function(evt) {
                if (t.closed)
                    console.log("Connection closed (for tracking overlay)");
                else
                    console.log("Lost connection to server (for tracking overlay): ", evt.code);
                connectionLost(evt.code==1000);
            }


            /** Socket error handler */
            ws.onerror = function(evt) {
                console.log("Server connection error (tracking overlay): ");
                connectionLost(false);
            };


            /*
             * A failed connection normally gives both an error and a close event.
             * Handle only the first one, otherwise the backoff is counted twice.
             */
            function connectionLost(normal) {
                if (ended)
                    return;
                ended = true;
                clearInterval(t.kalive);
                if (t.closed)
                    return;

                closeHandler();
                if (normal)
                    normalRetry();
                else
                    errorRetry();
            }

        }).catch( e => {
            if (t.closed || attempt != t.attempt)
                return;
            console.error("Cannot open websocket (tracking overlay): ", e);
            errorRetry();
        });


        function closeHandler() {
            if (t.onclose != null)
                t.onclose();
        }


        function normalRetry() {
            t.retry = 5;
        }


        function errorRetry() {
            if (t.cretry < 10) {
                t.retry = Math.pow(2, t.cretry+1);  // 2, 4, 8, ...
                t.cretry++;
            }
            else {
                console.log("Giving up connecting (tracking overlay)");
                t.retry = -1; // GIVE UP after 10 attempts
            }
        }

    }


    /**
     * Drop the current socket (if any) without triggering any retry handling.
     * This is safe also if the socket is still connecting.
     */
    detach() {
        const t = this;
        clearInterval(t.kalive);
        t.kalive = null;
        const ws = t.websocket;
        t.websocket = null;
        if (ws == null)
            return;
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)
            ws.close();
    }


    /**
     * Replace the connection with a new one right away, using the current
     * authentication. This works whatever state the current connection is in
     * (even if it has not been established yet) and does not use the retry delay.
     * The onopen callback is called when the new connection is open.
     */
    reconnect() {
        if (this.closed)
            return;
        this.cretry = 0;
        this.open();
    }



    /**
    * Suspend the map-updater for a given time
    */
    suspend(time) {
        console.assert(time>0, "(suspend) time<=0");
        this.suspend = true;
        setTimeout( ()=> { this.suspend = false; }, time);
    }


    isConnected() {
        return (this.websocket != null
            && this.websocket.readyState === WebSocket.OPEN);
    }

    /**
     * Close the map-updater permanently. Unlike reconnect(), no attempt is made
     * to reconnect and it cannot be reopened.
     */
    close() {
        this.closed = true;
        clearInterval(this.timer);
        clearInterval(this.kalive);
        if (this.websocket != null)
            this.websocket.close();
    }


    /**
     * Send a text on the websocket. Returns false if the connection is not open.
     */
    send(txt) {
        const ws = this.websocket;
        if (ws == null || ws.readyState !== WebSocket.OPEN)
            return false;
        ws.send(txt);
        return true;
    }


    reportLayer(ly) {
        var msg = 'BASELAYER,'+ly;
        this.send(msg);
    }



    /**
     * Subscribe to updates from the server
     */
    subscribe(flt, c, tag, keep) {
        console.assert(flt!=null && flt!="", "(subscribe) flt is empty or null");
        console.assert(c!=null, "(subscribe) c is null");
        this.subscriber = c;
        this.suspend = false;
        var ext = CONFIG.mb.getExtent();
        var scale = CONFIG.mb.getScale();

        /* Send a subscribe command to server with filter-profile, map-extent and scale */
        var top = ext[3];
        var bottom = ext[1];

        var msg = 'SUBSCRIBE,' + flt+',' +
            roundDeg(ext[0])+ ',' + roundDeg(bottom)+ ',' + roundDeg(ext[2])+ ',' + roundDeg(top)+ ',' +
            Math.round(scale)  + (keep ? ",true" : ",false") + (tag ? ","+tag : "") ;

        this.send(msg);
            /* If not connected, the onopen callback should subscribe again */


        function roundDeg(x)
            { return Math.round(x*1000)/1000; }
    }

} /* class */
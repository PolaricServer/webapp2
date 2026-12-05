/*
 Map browser based on OpenLayers 5. Tracking.
 Publish/subscribe service. Based on websocket connection with Polaric Server backend.

 Copyright (C) 2017-2023 Øyvind Hanssen, LA7ECA, ohanssen@acm.org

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
 * Websocket connection to server for generic publish/subscribe service
 */

pol.tracking.PubSub = class {

    constructor (server) {
        const t = this;
        t.server = server;
        t.suspend = false;
        t.retry = -1;
        t.cretry = 0;
        t.firstopen = true;
        t.closed = false;
        t.kalive = null;
        t.websocket = null;
        t.attempt = 0;
            /* Identifies the latest connection attempt. Used to discard attempts that
             * have been superseded by a newer one (see open() and reconnect()) */

        t.onopen = null;
        t.onclose = null;
        t.subscriptions = [];
        t.rooms = {};
            /* Each room is an array of subscribers (callback functions) */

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
        url += 'notify';
        console.log("Opening Websocket. URL: "+url);

        t.server.genAuthString(null).then( x => {
            /* Stopped, or superseded by a newer attempt (see reconnect()) */
            if (t.closed || attempt != t.attempt)
                return;

            const ws = new WebSocket(url+(x==null ? "" : "?"+x));
            t.websocket = ws;
            let ended = false;

            /* Socket connected handler */
            ws.onopen = function() {
                console.log("Connected to server (for notify service).");
                $("#warnmode").addClass("warn_hidden");
                if (t.onopen != null && t.firstopen)
                    t.onopen();
                t.firstopen = false;
                t.restoreSubs();
                t.retry = -1;  t.cretry = 0;
                if (t.kalive!=null)
                    clearInterval(t.kalive);
                t.kalive = setInterval(()=> t.send("****"), 120000);
            };


            /* Incoming message on socket */
            ws.onmessage = function(evt) {
                const slc = evt.data.indexOf(",");
                const txt1 = evt.data.slice(0,slc);
                const txt2 = evt.data.slice(slc+1);
                const room = t.rooms[txt1];

                if ((!t.suspend) && room != null)
                    for (const i in room)
                        if (room[i].json) room[i].cb( JSON.parse(txt2));
                        else room[i].cb(txt2);
            };


            /* Socket close handler. Retry connection. */
            ws.onclose = function(evt) {
                if (t.closed)
                    console.log("Connection closed");
                else
                    console.log("Lost connection to server (pubsub): ", evt.code, evt.reason);
                connectionLost(evt.code==1000);
            }


            /** Socket error handler */
            ws.onerror = function(evt) {
                console.log("Server connection error (pubsub)");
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
            console.error("Cannot open websocket (pubsub): ", e);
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
                console.log("Giving up connecting (pubsub)");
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
     * authentication. Subscriptions are restored when the new connection is open.
     * This works whatever state the current connection is in (even if it has
     * not been established yet) and does not use the retry delay.
     */
    reconnect() {
        const t = this;
        if (t.closed)
            return;
        const had = (t.websocket != null);
        t.cretry = 0;
        t.open();
        if (had && t.onclose != null)
            t.onclose();
    }


    /**
     * Suspend the updater for a given time
     */
    suspend(time) {
        console.assert(time>0, "Assertion failed");
        this.suspend = true;
        setTimeout( () => {this.suspend = false; }, time);
    }


    isConnected() {
        if (this.websocket==null)
            return false;
        return (this.websocket.readyState === WebSocket.OPEN);
    }

    /**
     * Close it. The connection is restored by the retry mechanism. See also reconnect().
     */
    close() {
        if (this.websocket != null)
            this.websocket.close();
    }


    /**
     * Close it permanently. Unlike close(), no attempt is made to reconnect.
     */
    stop() {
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



    /**
     * Send a raw text to a room (through the websocket connection)
     */
    putText(room, txt) {
        if (!this.send('PUT,' + room + ","+ txt))
            console.log("Pubsub not connected. Message to room not sent: "+room);
    }



    /**
     * Send a object to a room (through the websocket connection)
     */
    put(room, obj) {
        this.putText(room, JSON.stringify(obj));
    }



    restoreSubs() {
        for (const rm of Object.keys(this.rooms))
            if (this.rooms[rm] != null)
                this.send('SUBSCRIBE,' + rm);
    }



    /**
     * Subscribe to updates from the server in a given room.
     * A subscriber is a callback function to be called when notifications arrive.
     * it is returned to allow unsubscribing.
     * Allow multiple subscribers to a room.
     */
    subscribe(room, c, text) {
        console.assert(room!=null && room!="", "Room is null or blank");
        console.assert(c!=null, "Client is null" );
        if (!this.rooms[room] || this.rooms[room] == null) {
            this.rooms[room] = new Array();
            this.send('SUBSCRIBE,' + room);
                /* If not connected yet, subscriptions are restored when it is */
        }
        this.rooms[room].push({cb:c, json:!text});
        this.suspend = false;
        return c;
    }


    /**
     * Unsubscribe all subscribers to a room
     */
    unsubscribeAll(room) {
        this.rooms[room] = null;
    }


    /**
     * Unsubscribe from a room.
     */
    unsubscribe(room, c) {
        console.assert(room!=null && room!="" && this.rooms[room]
            && this.rooms[room] != null && c!=null, "Assertion failed");
        var clients = this.rooms[room];
        if (clients == null || clients.length == 0)
            return;

        /* if only one subscriber, set list to null and unsubscribe on server */
        if (clients.length == 1) {
            this.rooms[room] = null;
            this.send('UNSUBSCRIBE,' + room);
        }
        else for (let i in clients)
            if (clients[i].cb == c)
                clients.splice(i, 1);
    }

} /* class */


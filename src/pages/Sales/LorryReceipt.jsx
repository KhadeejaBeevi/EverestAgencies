import Banner from "../../components/Banner/Banner.jsx";
import React, {
    useState,
    useEffect,
    useRef,
} from "react";
import { auth, db } from "../../components/firebase";
import {
    doc,
    getDoc
} from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import {
    Plus,
    X,
    Upload,
    Camera,
    RefreshCcw,
    Truck,
    Loader2,
    Pencil,
    ScanText,
    Search,
} from "lucide-react";

import "./LorryReceipt.css";
import { apiFetch } from "../../api/apiClient";
import { findTrackingLink, openTracking } from "./trackingLinks";
import ProfessionalCourierSection from "./ProfessionalCourierSection";
import CopyButton from "./CopyButton";
import { readLRFree, fixKnownFormats } from "./lrFreeReader";

const todayIso = () => {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
};

const emptyForm = () => ({
    date: todayIso(),
    transporterName: "",
    lrNumber: "",
    lrType: "",
    lrdate: "",
    partyName: "",
    destination: "",
    driverName: "",
    deliveryTerms: "",
    paymentStatus: "",
    verificationStatus: "",
    verifiedBy: "",
    billImage: null,
    lrImage: null,
});

// "2026-11-11" stays; anything else (e.g. "11-11-2026") is not a date input value.
const isoOrEmpty = (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(value || "").slice(0, 10)) ? String(value).slice(0, 10) : "";

const LRPage = () => {

    const [openPopup, setOpenPopup] = useState(false);
    const [lrTypeFilter, setLrTypeFilter] = useState("All");
    // Which list the page shows: "lr" (LR register) or "courier"
    // (Professional Courier bookings). Remembered on this device.
    const [pageView, setPageView] = useState(
        () => localStorage.getItem("lrPageView") === "courier" ? "courier" : "lr"
    );
    const changePageView = (view) => {
        setPageView(view);
        localStorage.setItem("lrPageView", view);
    };
    const [lrData, setLrData] = useState([]);

    const videoRef = useRef(null);

    const canvasRef = useRef(null);


    const [userRole, setUserRole] = useState("");

    const [cameraOn, setCameraOn] = useState(false);
    const [captureType, setCaptureType] = useState("lr");
    const [facingMode, setFacingMode] =
        useState("environment");

    // LR number read from the LR image (OCR)
    const [lrReading, setLrReading] = useState(false);
    const [lrReadMessage, setLrReadMessage] = useState("");
    // True while the LR number field still holds what OCR filled in,
    // so a new image can replace it but a typed number is kept.
    const lrNumberAutoFilled = useRef(false);

    const [formData, setFormData] = useState(emptyForm);

    // The LR being edited (pencil), or null when adding a new LR.
    const [editingItem, setEditingItem] = useState(null);
    const [saving, setSaving] = useState(false);

    const closePopup = () => {
        setOpenPopup(false);

        // Leaving an edit: the next "Add LR" starts empty.
        if (editingItem) {
            setEditingItem(null);
            setFormData(emptyForm());
            lrNumberAutoFilled.current = false;
            setLrReadMessage("");
        }
    };

    const openAdd = () => {
        if (editingItem) {
            setEditingItem(null);
            setFormData(emptyForm());
            lrNumberAutoFilled.current = false;
            setLrReadMessage("");
        }
        setOpenPopup(true);
    };

    // Pencil: open the form with every detail of this LR.
    const openEdit = (item) => {
        setEditingItem(item);
        lrNumberAutoFilled.current = false;
        setLrReadMessage("");
        setFormData({
            ...emptyForm(),
            date: isoOrEmpty(item.lr_todaydate) || todayIso(),
            transporterName: item.transporter_name || "",
            lrNumber: item.lr_number || "",
            lrType: item.lr_type || "",
            lrdate: isoOrEmpty(item.lr_date),
            partyName: item.party_name || "",
            destination: item.destination || "",
            driverName: item.driver_name || "",
            deliveryTerms: item.delivery_terms || "",
            paymentStatus: item.payment_status || "",
        });
        setOpenPopup(true);
    };

    const transporterOptions = [
        "APS",
        "Professional Courier",
        "DTDC",
        "VRL",
        "Blue Dart",
        "TTC Cargo",
        "Jayem Courier",
        "Bullet Cargo",
        "Alleppey Parcel Service",
        "Shree Tirupati Courier",
    ];

    const driverOptions = [
        "Anil",
        "Ajesh",
        "Vinod",
        "Ashokan",
        "Gijo",
        "Sreelal",
        "Libin",
    ];

  
    const handleChange = (e) => {

        const { name, value } = e.target;

        if (name === "lrNumber") {
            lrNumberAutoFilled.current = false;
        }

        setFormData({
            ...formData,
            [name]: value,
        });
    };
    const BASE_URL = "/serverphp/";

    // Fill the empty form fields with what was read from the LR image.
    // The LR number replaces only an empty or earlier auto-filled number,
    // so a number typed by hand is kept.
    const applyRead = (result) => {
        setFormData((prev) => {

            const next = { ...prev };

            if (
                result.lr_number &&
                (!prev.lrNumber || lrNumberAutoFilled.current)
            ) {
                next.lrNumber = fixKnownFormats(result.lr_number, result.transporter_name || prev.transporterName);
                lrNumberAutoFilled.current = true;
            }

            const fill = (field, value) => {
                if (!prev[field] && value) next[field] = value;
            };

            fill("transporterName", result.transporter_name);
            fill("lrdate", isoOrEmpty(result.lr_date));
            fill("lrType", result.lr_type);
            fill("partyName", result.party_name);
            fill("destination", result.destination);
            fill("deliveryTerms", result.delivery_terms);
            fill("paymentStatus", result.payment_status);

            return next;
        });
    };

    // A number that looks complete: mostly digits, few letters
    // ("T5AI00747069", "JET3945586", "4512345"), not OCR noise.
    const looksClean = (value) => {
        const v = String(value || "");
        const digits = (v.match(/\d/g) || []).length;
        return digits >= 6 && v.length - digits <= 4;
    };

    // Read the LR image on the server (read_lr.php) and, unless the server
    // read a clean number next to its "LR No" label, also with the free
    // reader in the browser. A number read next to the label always wins
    // over any other number on the slip; when the label is there but its
    // number is unreadable, the field is left for the user to type.
    const readLrNumber = async (file, transporterName) => {

        if (!file) return;

        setLrReading(true);
        setLrReadMessage("Reading LR number from the image...");

        let server = null;
        let browser = null;

        try {

            const data = new FormData();
            data.append("lrImage", file);
            data.append("transporterName", transporterName || "");

            const res = await apiFetch(
                "/serverphp/read_lr.php",
                {
                    method: "POST",
                    body: data,
                }
            );

            const result = await res.json();

            if (result.status === "success") {
                server = result;
            }

        } catch (err) {

            console.log("Server LR reader:", err);
        }

        const serverGood =
            server && server.lr_number && server.lr_source === "label" && looksClean(server.lr_number);

        if (!serverGood) {

            try {

                browser = await readLRFree(
                    file,
                    (message) => setLrReadMessage(message),
                    transporterName || ""
                );

            } catch (err) {

                console.log("Free LR reader:", err);
            }
        }

        // Only numbers that look complete after the known corrections
        // (P5AH00804938, JET3945586, 4512345) are filled in; OCR noise
        // such as "PORHZGBEL978IO" never is.
        const fixedOf = (r) => fixKnownFormats(r.lr_number, r.transporter_name || transporterName);
        const usable = (r) => Boolean(r?.lr_number) && looksClean(fixedOf(r));

        const order = [
            serverGood ? server : null,
            browser?.lr_source === "spot" ? browser : null,
            server?.lr_source === "label" ? server : null,
            browser?.lr_source === "label" ? browser : null,
        ];

        let chosen = order.find(usable) || null;

        // A label was seen but its number is not readable: ask the user,
        // never fall back to another number from the slip.
        const labelSeen =
            server?.lr_unclear || browser?.lr_unclear ||
            server?.lr_source === "label" || browser?.lr_source === "label" || browser?.lr_source === "spot";

        if (!chosen && !labelSeen) {
            chosen = [server, browser].find((r) => r?.lr_source === "other" && usable(r)) || null;
        }

        const unclear = !chosen && Boolean(labelSeen);

        // Other details (date, destination ...) from the browser reader,
        // which reads them more completely; the LR number from `chosen`.
        if (browser) applyRead({ ...browser, lr_number: "" });
        if (chosen) applyRead({ ...chosen, lr_date: chosen === browser ? chosen.lr_date : "" });

        setLrReadMessage(
            chosen
                ? "LR number read from the image. Please check it."
                : unclear
                    ? "The number next to \"LR No\" is not clear enough to read. Please type it."
                    : "LR number not found in the image. Type it, or retake a clearer photo."
        );

        setLrReading(false);
    };

    const handleImage = (e) => {

        const file = e.target.files[0];

        if (!file) return;

        setFormData((prev) => ({
            ...prev,
            lrImage: file,
        }));

        readLrNumber(file, formData.transporterName);
    };

    const handleTrack = async (item) => {

        const message = await openTracking(
            item.transporter_name,
            item.lr_number
        );

        if (message) {
            alert(message);
        }
    };

    // Small pencil next to a missing LR number: type just the number.
    const editLrNumber = async (item) => {

        const value = window.prompt(
            "LR Number",
            item.lr_number || ""
        );

        if (value === null) return;

        try {

            const res = await apiFetch(
                "/serverphp/update_lr_number.php",
                {
                    method: "POST",
                    body: JSON.stringify({
                        id: item.id,
                        lrNumber: value.trim(),
                    }),
                }
            );

            const result = await res.json();

            if (result.status === "success") {
                fetchLR();
            } else {
                alert(result.message || "Could not save LR number");
            }

        } catch (err) {

            console.log(err);

            alert("Could not save LR number");
        }
    };

    const isPdfFile = (file) =>
        Boolean(file) && (file.type === "application/pdf" || /\.pdf$/i.test(file.name || ""));

    const handleBillImage = (e) => {

        const file = e.target.files[0];

        if (file) {

            setFormData({
                ...formData,
                billImage: file,
            });
        }
    };
    const fetchLR = async () => {

        try {

            const res = await apiFetch(
                "/serverphp/get_lr.php"
            );

            const data = await res.json();
console.log("LR DATA:", data);
            setLrData(data);

        } catch (err) {

            console.log(err);
        }
    };



    useEffect(() => {

        const unsubscribe = onAuthStateChanged(auth, async (user) => {

            if (!user) {
                setUserRole("");
                return;
            }

            try {

               

                const roleRef = doc(db, "roles", user.uid);

                const roleSnap = await getDoc(roleRef);

                if (roleSnap.exists()) {

                    const adminRole = roleSnap.data().role || "";

                    if (adminRole.toLowerCase().trim() === "admin") {

                        setUserRole("admin");

                        return;

                    }

                }


                const userRef = doc(db, "Users", user.uid);

                const userSnap = await getDoc(userRef);

                if (userSnap.exists()) {

                    const userData = userSnap.data();

                    console.log("USER DATA:", userData);

                    setUserRole(userData.role || "");

                }

            } catch (err) {

                console.log(err);

            }

        });

        return () => unsubscribe();

    }, []);
    useEffect(() => {
        fetchLR();
    }, []);
    const deleteLR = async (id) => {

        const confirmDelete =
            window.confirm(
                "Delete this LR?"
            );

        if (!confirmDelete) return;

        try {

            await apiFetch(
                `/serverphp/delete_lr.php?id=${id}`
            );

            fetchLR();

        } catch (err) {

            console.log(err);
        }
    };
    const updateVerification = async (
        id,
        verificationStatus,
        verifiedBy
    ) => {

        try {

            await apiFetch(
                "/serverphp/update_lr_verification.php",
                {
                    method: "POST",
                    headers: {
                        "Content-Type":
                            "application/json",
                    },
                    body: JSON.stringify({
                        id,
                        verificationStatus,
                        verifiedBy,
                    }),
                }
            );

            fetchLR();

        } catch (err) {

            console.log(err);
        }
    };
    // START CAMERA
    const startCamera = async () => {

        try {

            const stream =
                await navigator.mediaDevices.getUserMedia({
                    video: {
                        facingMode,
                    },
                    audio: false,
                });

            if (videoRef.current) {

                videoRef.current.srcObject = stream;

                videoRef.current.setAttribute(
                    "playsInline",
                    true
                );

                videoRef.current.setAttribute(
                    "autoplay",
                    true
                );

                videoRef.current.muted = true;

                await videoRef.current.play();
            }

        } catch (err) {

            console.error("Camera error:", err);

            alert("Camera not available");
        }
    };

    // OPEN CAMERA
    const openCamera = async () => {

        setCameraOn(true);

        setTimeout(() => {
            startCamera();
        }, 100);
    };

    const captureImage = async () => {

        const canvas = canvasRef.current;

        const video = videoRef.current;

        canvas.width = video.videoWidth;

        canvas.height = video.videoHeight;

        const ctx = canvas.getContext("2d");

        ctx.drawImage(video, 0, 0);

        canvas.toBlob((blob) => {

            const file = new File(
                [blob],
                `${captureType}-camera.png`,
                {
                    type: "image/png",
                }
            );

            if (captureType === "bill") {

                setFormData((prev) => ({
                    ...prev,
                    billImage: file,
                }));

            } else {

                setFormData((prev) => ({
                    ...prev,
                    lrImage: file,
                }));

                readLrNumber(file, formData.transporterName);
            }

        });

        // STOP CAMERA

        video.srcObject
            .getTracks()
            .forEach((t) => t.stop());

        setCameraOn(false);
    };

    
    const switchCamera = () => {

        const newMode =
            facingMode === "environment"
                ? "user"
                : "environment";

        setFacingMode(newMode);

        if (videoRef.current?.srcObject) {

            videoRef.current.srcObject
                .getTracks()
                .forEach((t) => t.stop());
        }

        setTimeout(() => {
            startCamera();
        }, 200);
    };

    const handleSubmit = async (e) => {

        e.preventDefault();

        if (saving) return;

        setSaving(true);

        try {

            const data = new FormData();

            if (editingItem) {
                data.append("id", editingItem.id);
            }

            data.append("date", formData.date);

            data.append(
                "transporterName",
                formData.transporterName
            );

            data.append(
                "lrNumber",
                formData.lrNumber
            );

            data.append(
                "lrType",
                formData.lrType
            );

            data.append(
                "partyName",
                formData.partyName
            );

            data.append(
                "driverName",
                formData.driverName
            );

            data.append(
                "deliveryTerms",
                formData.deliveryTerms
            );

            data.append(
                "paymentStatus",
                formData.paymentStatus
            );
            data.append("lrdate", formData.lrdate);

            data.append("destination", formData.destination);

            if (formData.billImage) {

                data.append(
                    "billImage",
                    formData.billImage
                );
            }

            if (formData.lrImage) {

                data.append(
                    "lrImage",
                    formData.lrImage
                );
            }

            const res = await apiFetch(
                editingItem ? "/serverphp/edit_lr.php" : "/serverphp/add_lr.php",
                {
                    method: "POST",
                    body: data,
                }
            );

            const result = await res.json();

            if (result.status === "success") {

                alert(editingItem ? "LR Updated" : "LR Saved");

                fetchLR();

                setOpenPopup(false);
                setEditingItem(null);

                lrNumberAutoFilled.current = false;
                setLrReadMessage("");

                setFormData(emptyForm());

            } else {

                alert(result.message || "Save Failed");
            }

        } catch (err) {

            console.log(err);

            alert("Error saving LR");

        } finally {

            setSaving(false);
        }
    };


    const verifyLR = async (id, verifier) => {

        try {

            const res = await apiFetch(
                "/serverphp/update_lr_verification.php",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        id,
                        verificationStatus: "Verified",
                        verifiedBy: verifier,
                    }),
                }
            );

            const data = await res.json();

            if (data.status === "success") {

                fetchLR();

            } else {

                alert("Verification failed");
            }

        } catch (err) {

            console.log(err);
        }
    };
    const [filterDate, setFilterDate] = useState("");
    const [searchText, setSearchText] = useState("");
    const filteredLRData = lrData.filter((item) => {

        // SEARCH (LR number, party, transporter, destination, driver)
        const q = searchText.trim().toLowerCase();
        const matchesSearch =
            !q ||
            [
                item.lr_number,
                item.party_name,
                item.transporter_name,
                item.destination,
                item.driver_name,
            ].some((v) =>
                String(v || "").toLowerCase().includes(q)
            );

        // DATE FILTER
        const matchesDate =
            !filterDate || item.lr_date === filterDate;

        // LR TYPE FILTER
        const matchesType =
            lrTypeFilter === "All"
                ? true
                : item.lr_type === lrTypeFilter;

        return matchesSearch && matchesDate && matchesType;
    });
    return (
        <div className="min-h-screen bg-gray-100 p-3 sm:p-5 overflow-x-hidden">
            <Banner />
           
            <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">

                
                {pageView === "lr" ? (
                    <button
                        onClick={openAdd}
                        title="Add LR"
                        className="w-14 h-14 bg-green-600 hover:bg-green-700 text-white rounded-2xl shadow-lg flex items-center justify-center"
                    >
                        <Plus size={28} />
                    </button>
                ) : (
                    <div className="w-14"></div>
                )}

                {/* CENTER HEADING */}
                <div className="flex-1 flex justify-center">
                    <h1 className="text-2xl font-bold text-gray-800">
                        LR Management
                    </h1>
                </div>

                <div className="w-14"></div>

            </div>

            {/* LR / PROFESSIONAL COURIER TOGGLE */}
            <div className="flex justify-center mb-5">
                <div className="inline-flex bg-white rounded-2xl shadow-md p-1.5 gap-1">
                    <button
                        type="button"
                        onClick={() => changePageView("lr")}
                        className={`px-5 py-2.5 rounded-xl font-semibold transition ${pageView === "lr"
                            ? "bg-green-600 text-white"
                            : "text-gray-700 hover:bg-gray-100"
                            }`}
                    >
                        LR
                    </button>
                    <button
                        type="button"
                        onClick={() => changePageView("courier")}
                        className={`px-5 py-2.5 rounded-xl font-semibold transition ${pageView === "courier"
                            ? "bg-green-600 text-white"
                            : "text-gray-700 hover:bg-gray-100"
                            }`}
                    >
                        Professional Courier
                    </button>
                </div>
            </div>

            {pageView === "lr" && (<>
          
           <div className="bg-white rounded-3xl shadow-md p-4 mb-5 flex flex-col lg:flex-row gap-4 lg:items-end">

                <div className="w-full lg:w-80">
                    <label className="text-sm font-semibold text-gray-700">
                        Search LR
                    </label>

                    <div className="relative mt-1">
                        <Search
                            size={18}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                        />

                        <input
                            type="text"
                            value={searchText}
                            onChange={(e) => setSearchText(e.target.value)}
                            placeholder="LR No, Party, Transporter, Destination"
                            className="w-full border rounded-xl p-3 pl-10 pr-10 outline-none focus:ring-2 focus:ring-green-500"
                        />

                        {searchText && (
                            <button
                                type="button"
                                onClick={() => setSearchText("")}
                                title="Clear search"
                                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-full text-gray-500 hover:bg-gray-100"
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                </div>

                <div>
                    <label className="text-sm font-semibold text-gray-700">
                        Filter By Date
                    </label>

                    <input
                        type="date"
                        value={filterDate}
                        onChange={(e) => setFilterDate(e.target.value)}
                        className="border rounded-xl p-3 mt-1"
                    />
                </div>

                <button
                    onClick={() => setFilterDate("")}
                    className="bg-red-500 hover:bg-red-600 text-white px-5 py-3 rounded-xl"
                >
                    Clear
                </button>
              
                <div className="flex gap-3 flex-wrap mt-4">

                    <button
                        onClick={() => setLrTypeFilter("All")}
                        className={`px-5 py-2 rounded-xl font-semibold transition ${lrTypeFilter === "All"
                            ? "bg-black text-white"
                            : "bg-gray-200 text-gray-700"
                            }`}
                    >
                        All LR
                    </button>

                    <button
                        onClick={() => setLrTypeFilter("InComing LR")}
                        className={`px-5 py-2 rounded-xl font-semibold transition ${lrTypeFilter === "InComing LR"
                            ? "bg-black text-white"
                            : "bg-gray-200 text-gray-700"
                            }`}
                    >
                        InComing LR
                    </button>

                    <button
                        onClick={() => setLrTypeFilter("OutGoing LR")}
                        className={`px-5 py-2 rounded-xl font-semibold transition ${lrTypeFilter === "OutGoing LR"
                            ? "bg-black text-white"
                            : "bg-gray-200 text-gray-700"
                            }`}
                    >
                        OutGoing LR
                    </button>

                </div>
            </div>

            <div className="bg-white rounded-3xl shadow-md overflow-x-auto w-full lr-table-wrapper">

                {lrData.length === 0 ? (

                    <div className="p-10 text-center text-gray-500">
                        No LR Added Yet
                    </div>

                ) : (

                   <table className="w-full min-w-[1100px] text-sm lr-table">

                        <thead className="bg-green-600 text-white">

                            <tr>
                                <th className="p-4 text-left">Edit</th>
                                <th className="p-4 text-left">Date</th>
                                <th className="p-4 text-left">Transporter</th>
                                <th className="p-4 text-left">LR No / Track</th>
                                <th className="p-4 text-left">LR Type</th>
                                <th className="p-4 text-left">LR Date</th>
                                <th className="p-4 text-left">Party Name</th>
                                <th className="p-4 text-left">Destination</th>
                                <th className="p-4 text-left">Driver</th>
                                <th className="p-4 text-left">Delivery Terms</th>
                                <th className="p-4 text-left">Payment</th>
                                <th className="p-4 text-left">Bill Image</th>
                                <th className="p-4 text-left">LR Image</th>
                                <th className="p-4 text-left">
                                    Verification
                                </th>

                                <th className="p-4 text-left">
                                    Verified By
                                </th>

                            </tr>

                        </thead>
                        <tbody>

                            {filteredLRData.length === 0 && (
                                <tr>
                                    <td
                                        colSpan={15}
                                        className="p-10 text-center text-gray-500"
                                    >
                                        No LR found
                                    </td>
                                </tr>
                            )}

                            {filteredLRData.map((item) => (

                                <tr
                                    key={item.id}
                                    className="border-b hover:bg-gray-50"
                                >

                                    <td className="p-4">
                                        <button
                                            type="button"
                                            onClick={() => openEdit(item)}
                                            title="Edit LR details"
                                            className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700"
                                        >
                                            <Pencil size={16} />
                                        </button>
                                    </td>

                                    <td className="p-4">
                                        {item.lr_todaydate}
                                    </td>

                                    <td className="p-4">
                                        {item.transporter_name}
                                    </td>

                                    <td className="p-4">

                                        <div className="flex items-center gap-2 whitespace-nowrap">

                                            {item.lr_number ? (
                                                <span className="font-mono font-semibold">
                                                    {item.lr_number}
                                                </span>
                                            ) : (
                                                <span className="text-gray-400">
                                                    No LR No
                                                </span>
                                            )}

                                            {/* LR number saved -> copy button; no LR number yet -> pencil to add it */}
                                            {item.lr_number ? (
                                                <CopyButton text={item.lr_number} title="Copy LR number" />
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => editLrNumber(item)}
                                                    title="Add LR number"
                                                    className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600"
                                                >
                                                    <Pencil size={14} />
                                                </button>
                                            )}

                                        </div>

                                        {item.lr_number && (

                                            <button
                                                type="button"
                                                onClick={() => handleTrack(item)}
                                                title={
                                                    findTrackingLink(item.transporter_name)
                                                        ? `Track on ${findTrackingLink(item.transporter_name).name} site`
                                                        : "No tracking site set up for this transporter"
                                                }
                                                className="mt-2 inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-xl text-sm font-semibold"
                                            >
                                                <Truck size={15} />
                                                Track
                                            </button>
                                        )}

                                    </td>

                                    <td className="p-4">
                                        {item.lr_type}
                                    </td>

                                    <td className="p-4">
                                        {item.lr_date}
                                    </td>

                                    <td className="p-4">
                                        {item.party_name}
                                    </td>

                                    <td className="p-4">
                                        {item.destination}
                                    </td>


                                    <td className="p-4">
                                        {item.driver_name}
                                    </td>

                                    <td className="p-4">
                                        {item.delivery_terms}
                                    </td>

                                    <td className="p-4">

                                        <span
                                            className={`px-3 py-1 rounded-full text-sm font-semibold ${item.payment_status === "Paid"
                                                ? "bg-green-100 text-green-700"
                                                : "bg-red-100 text-red-700"
                                                }`}
                                        >
                                            {item.payment_status}
                                        </span>

                                    </td>

                                    <td className="p-4">

                                        {item.bill_image && /\.pdf$/i.test(item.bill_image) ? (

                                            <button
                                                type="button"
                                                title="Open bill PDF"
                                                onClick={() => window.open(BASE_URL + item.bill_image, "_blank")}
                                                className="w-16 h-16 rounded-xl border bg-red-50 text-red-600 font-bold"
                                            >
                                                PDF
                                            </button>

                                        ) : item.bill_image ? (

                                            <img
                                                src={BASE_URL + item.bill_image}
                                                alt="LR"
                                                className="w-16 h-16 rounded-xl object-cover border cursor-pointer"
                                                onClick={() =>
                                                    window.open(
                                                        BASE_URL + item.bill_image,
                                                        "_blank"
                                                    )
                                                }
                                            />

                                        ) : (
                                            "No Image"
                                        )}

                                    </td>

                                    <td className="p-4">

                                        {item.lr_image ? (

                                            <img
                                                src={BASE_URL + item.lr_image}
                                                alt="LR"
                                                className="w-16 h-16 rounded-xl object-cover border cursor-pointer"
                                                onClick={() =>
                                                    window.open(
                                                        BASE_URL + item.lr_image,
                                                        "_blank"
                                                    )
                                                }
                                            />

                                        ) : (
                                            "No Image"
                                        )}

                                    </td>
                                    <td className="p-4">

                                        {item.verification_status === "Verified" ? (

                                            <span className="bg-green-100 text-green-700 px-3 py-2 rounded-xl font-semibold">
                                                Verified
                                            </span>

                                        ) : (

                                            <span className="bg-yellow-100 text-yellow-700 px-3 py-2 rounded-xl font-semibold">
                                                Pending
                                            </span>

                                        )}

                                    </td>

                                    <td className="p-4">

                                        {item.verification_status === "Verified" ? (

                                            <span className="bg-green-100 text-green-700 px-3 py-2 rounded-xl font-semibold">
                                                Verified by {item.verified_by}
                                            </span>

                                        ) : (

                                            <div className="flex gap-2 verification-box">

                                                <input
                                                    list={`verifier-list-${item.id}`}
                                                    id={`verifier-${item.id}`}
                                                    placeholder="Select or Type Verifier"
                                                    className="border rounded-xl px-3 py-2"
                                                    defaultValue=""
                                                />

                                                <datalist id={`verifier-list-${item.id}`}>

                                                    <option value="Sunitha" />

                                                    <option value="Aji" />

                                                    <option value="Bibi" />

                                                    <option value="Saxon" />

                                                    <option value="Clinton" />

                                                    <option value="Roshan" />

                                                    <option value="Dalcy" />

                                                    <option value="KSEB" />

                                                </datalist>

                                                <button
                                                    onClick={() => {

                                                        const verifier =
                                                            document.getElementById(
                                                                `verifier-${item.id}`
                                                            ).value;

                                                        if (!verifier) {
                                                            alert("Select verifier");
                                                            return;
                                                        }

                                                        verifyLR(item.id, verifier);
                                                    }}
                                                    className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl"
                                                >
                                                    Verify
                                                </button>

                                            </div>

                                        )}

                                    </td>


                                </tr>
                            ))}

                        </tbody>

                    </table>
                )}
            </div>

            </>)}

            {/* Professional Courier bookings imported from the courier's Excel */}
            {pageView === "courier" && <ProfessionalCourierSection />}

            {openPopup && (

                <div className="fixed inset-0 bg-white z-[100000] overflow-y-auto">

                    <div className="sticky top-0 bg-white border-b px-5 py-4 flex items-center justify-between z-50 shadow-sm">

                        <h2 className="text-2xl font-bold text-gray-800">
                            {editingItem ? "Edit LR" : "Add LR"}
                        </h2>

                        <button
                            onClick={closePopup}
                            className="bg-red-100 hover:bg-red-200 text-red-600 p-3 rounded-full"
                        >
                            <X size={24} />
                        </button>

                    </div>

                   
                 <div className="p-3 sm:p-5 pb-32">

                        <form
                            onSubmit={handleSubmit}
                            className="space-y-5 max-w-3xl mx-auto"
                        >

                           
                            <div>

                                <label className="font-semibold text-gray-700">
                                    Date
                                </label>

                                <input
                                    type="date"
                                    name="date"
                                    value={formData.date}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                />

                            </div>

                            
                            <div>

                                <label className="font-semibold text-gray-700">
                                    Transporter Name
                                </label>

                                <input
                                    list="transporters"
                                    name="transporterName"
                                    value={formData.transporterName}
                                    onChange={handleChange}
                                    placeholder="Select or Type Transporter"
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                />

                                <datalist id="transporters">

                                    {transporterOptions.map((item, index) => (

                                        <option
                                            key={index}
                                            value={item}
                                        />
                                    ))}

                                </datalist>

                            </div>

                            
                            <div>

                                <label className="font-semibold text-gray-700">
                                    InComing / OutGoing LR
                                </label>

                                <select
                                    name="lrType"
                                    value={formData.lrType}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                >
                                    <option value="">
                                        Select Type
                                    </option>

                                    <option value="InComing LR">
                                        InComing LR
                                    </option>

                                    <option value="OutGoing LR">
                                        OutGoing LR
                                    </option>

                                </select>

                            </div>
                            <div>

                                <label className="font-semibold text-gray-700">
                                    LR Date
                                </label>

                                <input
                                    type="date"
                                    name="lrdate"
                                    value={formData.lrdate}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                />

                            </div>

                            <div>

                                <label className="font-semibold text-gray-700">
                                    Party Name
                                </label>

                                <input
                                    type="text"
                                    name="partyName"
                                    placeholder="Enter Party Name"
                                    value={formData.partyName}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                />

                            </div>
                            <div>

                                <label className="font-semibold text-gray-700">
                                    Destination
                                </label>

                                <input
                                    type="text"
                                    name="destination"
                                    placeholder="Enter Destination"
                                    value={formData.destination}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    required
                                />

                            </div>

                            <div>

                                <label className="font-semibold text-gray-700">
                                    Driver Name
                                </label>

                                <input
                                    list="drivers"
                                    name="driverName"
                                    value={formData.driverName}
                                    onChange={handleChange}
                                    placeholder="Select or Type Driver"
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    
                                />

                                <datalist id="drivers">

                                    {driverOptions.map((item, index) => (

                                        <option
                                            key={index}
                                            value={item}
                                        />
                                    ))}

                                </datalist>

                            </div>

                            <div>

                                <label className="font-semibold text-gray-700">
                                    Delivery Terms
                                </label>

                                <select
                                    name="deliveryTerms"
                                    value={formData.deliveryTerms}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    
                                >

                                    <option value="">
                                        Select Delivery Type
                                    </option>

                                    <option value="Godown Delivery">
                                        Godown Delivery
                                    </option>

                                    <option value="Door Delivery">
                                        Door Delivery
                                    </option>

                                </select>

                            </div>

                           
                            <div>

                                <label className="font-semibold text-gray-700">
                                    Payment Status
                                </label>

                                <select
                                    name="paymentStatus"
                                    value={formData.paymentStatus}
                                    onChange={handleChange}
                                    className="w-full mt-2 border rounded-xl p-3 outline-none focus:ring-2 focus:ring-green-500"
                                    
                                >

                                    <option value="">
                                        Select Status
                                    </option>

                                    <option value="Paid">
                                        Paid
                                    </option>

                                    <option value="Not Paid">
                                        Not Paid
                                    </option>

                                </select>

                            </div>
                            <div>

                                <label className="font-semibold text-gray-700">
                                    Bill Image
                                </label>

                            <div className="flex gap-3 mt-3 flex-wrap mobile-stack">

                                
                                    <label className="flex-1 border-2 border-dashed rounded-2xl p-6 flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 min-h-[140px]">

                                        <Upload className="mb-2 text-gray-500" />

                                        <span className="text-gray-600 text-sm">
                                            Upload Bill (Image / PDF)
                                        </span>

                                        <input
                                            type="file"
                                            accept="image/*,application/pdf"
                                            onChange={handleBillImage}
                                            className="hidden"
                                        />

                                    </label>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCaptureType("bill");
                                            openCamera();
                                        }}
                                        className="flex-1 border-2 border-dashed rounded-2xl p-6 flex flex-col items-center justify-center hover:bg-green-50 min-h-[140px]"
                                    >

                                        <Camera className="mb-2 text-green-600" />

                                        <span className="text-gray-700 text-sm">
                                            Capture Bill Image
                                        </span>

                                    </button>

                                </div>

                                {editingItem && !formData.billImage && editingItem.bill_image && (
                                    <p className="text-sm text-gray-600 mt-3">
                                        Saved image:{" "}
                                        <a href={BASE_URL + editingItem.bill_image} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                                            open
                                        </a>
                                        {" "}(upload a new one only to replace it)
                                    </p>
                                )}

                                {formData.billImage && (

                                    <div className="mt-4">

                                        {isPdfFile(formData.billImage) ? (
                                            <div className="w-40 h-40 rounded-2xl border bg-red-50 flex flex-col items-center justify-center text-center p-2">
                                                <span className="text-red-600 font-bold text-2xl">PDF</span>
                                                <span className="text-xs text-gray-600 break-all mt-1">
                                                    {formData.billImage.name}
                                                </span>
                                            </div>
                                        ) : (
                                            <img
                                                src={URL.createObjectURL(formData.billImage)}
                                                alt="preview"
                                                className="w-40 h-40 object-cover rounded-2xl border"
                                            />
                                        )}

                                       
                                      <div className="flex gap-3 mt-3 flex-wrap mobile-stack">

                                            
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCaptureType("bill");
                                                    openCamera();
                                                }}
                                                className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl"
                                            >
                                                Retake
                                            </button>

                                            <label className="bg-yellow-500 hover:bg-yellow-600 text-white px-4 py-2 rounded-xl cursor-pointer">

                                                Reupload

                                                <input
                                                    type="file"
                                                    accept="image/*,application/pdf"
                                                    onChange={handleBillImage}
                                                    className="hidden"
                                                />

                                            </label>

                                            
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setFormData((prev) => ({
                                                        ...prev,
                                                        billImage: null,
                                                    }))
                                                }
                                                className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-xl"
                                            >
                                                Remove
                                            </button>

                                        </div>

                                    </div>

                                )}

                            </div>
                            
                            <div>

                                <label className="font-semibold text-gray-700">
                                    LR Image
                                </label>

                                <div className="flex gap-3 mt-3 flex-wrap mobile-stack">

                                    
                                    <label className="flex-1 border-2 border-dashed rounded-2xl p-6 flex flex-col items-center justify-center cursor-pointer hover:bg-gray-50 min-h-[140px]">

                                        <Upload className="mb-2 text-gray-500" />

                                        <span className="text-gray-600 text-sm">
                                            Upload LR Image
                                        </span>

                                        <input
                                            type="file"
                                            accept="image/*"
                                            capture="environment"
                                            onChange={handleImage}
                                            className="hidden"
                                        />

                                    </label>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCaptureType("lr");
                                            openCamera();
                                        }}
                                        className="flex-1 border-2 border-dashed rounded-2xl p-6 flex flex-col items-center justify-center hover:bg-green-50 min-h-[140px]"
                                    >

                                        <Camera className="mb-2 text-green-600" />

                                        <span className="text-gray-700 text-sm">
                                            Open Camera
                                        </span>

                                    </button>

                                </div>

                                {editingItem && !formData.lrImage && editingItem.lr_image && (
                                    <p className="text-sm text-gray-600 mt-3">
                                        Saved image:{" "}
                                        <a href={BASE_URL + editingItem.lr_image} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                                            open
                                        </a>
                                        {" "}(upload a new one only to replace it)
                                    </p>
                                )}

                                {formData.lrImage && (

                                    <div className="mt-4">

                                        <img
                                            src={URL.createObjectURL(formData.lrImage)}
                                            alt="preview"
                                            className="w-40 h-40 object-cover rounded-2xl border"
                                        />

                                        <div className="flex gap-3 mt-3 flex-wrap mobile-stack">

                                           
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setCaptureType("lr");
                                                    openCamera();
                                                }}
                                                className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl"
                                            >
                                                Retake
                                            </button>

                                            
                                            <label className="bg-yellow-500 hover:bg-yellow-600 text-white px-4 py-2 rounded-xl cursor-pointer">

                                                Reupload

                                                <input
                                                    type="file"
                                                    accept="image/*"
                                                    onChange={handleImage}
                                                    className="hidden"
                                                />

                                            </label>

                                           
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setFormData((prev) => ({
                                                        ...prev,
                                                        lrImage: null,
                                                    }))
                                                }
                                                className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-xl"
                                            >
                                                Remove
                                            </button>

                                        </div>

                                    </div>
                                )}

                            </div>

                            <div>

                                <label className="font-semibold text-gray-700">
                                    LR Number
                                </label>

                                <div className="flex gap-2 mt-2">

                                    <input
                                        type="text"
                                        name="lrNumber"
                                        value={formData.lrNumber}
                                        onChange={handleChange}
                                        placeholder={
                                            lrReading
                                                ? "Reading LR image..."
                                                : "Read from LR image, or type it"
                                        }
                                        className="flex-1 min-w-0 border rounded-xl p-3 font-mono uppercase outline-none focus:ring-2 focus:ring-green-500"
                                    />

                                    {formData.lrImage && (

                                        <button
                                            type="button"
                                            disabled={lrReading}
                                            onClick={() => {
                                                lrNumberAutoFilled.current = true;
                                                readLrNumber(
                                                    formData.lrImage,
                                                    formData.transporterName
                                                );
                                            }}
                                            className="flex items-center gap-2 bg-gray-100 hover:bg-gray-200 disabled:opacity-60 text-gray-700 px-4 rounded-xl font-semibold"
                                        >
                                            {lrReading ? (
                                                <Loader2 size={18} className="animate-spin" />
                                            ) : (
                                                <ScanText size={18} />
                                            )}
                                            Read
                                        </button>
                                    )}

                                </div>

                                {(lrReading || lrReadMessage) && (

                                    <p className="text-sm text-gray-600 mt-2">
                                        {lrReadMessage || "Reading LR number from the image..."}
                                    </p>
                                )}

                            </div>

                            <button
                                type="submit"
                                disabled={lrReading || saving}
                                className="w-full disabled:opacity-60 bg-green-600 hover:bg-green-700 text-white py-3 rounded-2xl font-semibold"
                            >
                                {saving ? "Saving..." : editingItem ? "Update LR" : "Save LR"}
                            </button>

                        </form>
                    </div>
                </div>
            )}

            {cameraOn && (

                <div className="fixed inset-0 bg-black/70 flex justify-center items-center z-[100001] p-4">

                    <div className="bg-white rounded-3xl p-4 w-full max-w-md relative">

                        <button
                            onClick={() => {

                                if (videoRef.current?.srcObject) {

                                    videoRef.current.srcObject
                                        .getTracks()
                                        .forEach((t) => t.stop());
                                }

                                setCameraOn(false);
                            }}
                            className="absolute top-3 right-3 bg-gray-100 p-2 rounded-full"
                        >
                            <X size={20} />
                        </button>

                        <h2 className="text-xl font-bold mb-4 text-center">
                            Capture LR Image
                        </h2>

                       
                        <video
                            ref={videoRef}
                            autoPlay
                            className="w-full rounded-2xl border"
                        />

                        
                        <div className="flex gap-3 mt-4">

                        
                            <button
                                type="button"
                                onClick={switchCamera}
                                className="flex-1 bg-gray-200 hover:bg-gray-300 py-3 rounded-2xl flex items-center justify-center gap-2 font-semibold"
                            >

                                <RefreshCcw size={18} />

                                Switch Camera

                            </button>

                            
                            <button
                                type="button"
                                onClick={captureImage}
                                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-3 rounded-2xl font-semibold"
                            >
                                Capture
                            </button>

                        </div>

                    </div>
                </div>
            )}

            <canvas
                ref={canvasRef}
                style={{ display: "none" }}
            />

        </div>
    );
};

export default LRPage;
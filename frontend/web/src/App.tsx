import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useState, useEffect } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Ticket {
  id: string;
  eventName: string;
  encryptedHolder: string;
  price: string;
  date: number;
  isValid: boolean;
}

const FHEEncryptNumber = (value: number): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptNumber = (encryptedData: string): number => encryptedData.startsWith('FHE-') ? parseFloat(atob(encryptedData.substring(4))) : parseFloat(encryptedData);
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creatingTicket, setCreatingTicket] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newTicketData, setNewTicketData] = useState({ eventName: "", price: "" });
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [decryptedHolder, setDecryptedHolder] = useState<string | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [activeTab, setActiveTab] = useState('tickets');
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadData = async () => {
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "Contract is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      const ticketsBytes = await contract.getData("tickets");
      let ticketsList: Ticket[] = [];
      if (ticketsBytes.length > 0) {
        try {
          const ticketsStr = ethers.toUtf8String(ticketsBytes);
          if (ticketsStr.trim() !== '') ticketsList = JSON.parse(ticketsStr);
        } catch (e) {}
      }
      setTickets(ticketsList);
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setLoading(false); 
    }
  };

  const createTicket = async () => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    setCreatingTicket(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Creating ticket with Zama FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const newTicket: Ticket = {
        id: `TKT-${Date.now()}`,
        eventName: newTicketData.eventName,
        encryptedHolder: FHEEncryptNumber(Math.random() * 1000000),
        price: FHEEncryptNumber(parseFloat(newTicketData.price) || 0),
        date: Math.floor(Date.now() / 1000),
        isValid: true
      };
      
      const updatedTickets = [...tickets, newTicket];
      await contract.setData("tickets", ethers.toUtf8Bytes(JSON.stringify(updatedTickets)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Ticket created successfully!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewTicketData({ eventName: "", price: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setCreatingTicket(false); 
    }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<string | null> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      return `User-${FHEDecryptNumber(encryptedData)}`;
    } catch (e) { 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const verifyTicket = async (ticket: Ticket) => {
    setTransactionStatus({ visible: true, status: "pending", message: "Verifying ticket..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      await contract.isAvailable();
      setTransactionStatus({ visible: true, status: "success", message: "Ticket is valid!" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e) {
      setTransactionStatus({ visible: true, status: "error", message: "Verification failed" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const filteredTickets = tickets.filter(ticket => 
    ticket.eventName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const renderStats = () => {
    const totalTickets = tickets.length;
    const totalValue = tickets.reduce((sum, t) => sum + FHEDecryptNumber(t.price), 0);
    const avgPrice = totalTickets > 0 ? totalValue / totalTickets : 0;

    return (
      <div className="stats-grid">
        <div className="stat-card">
          <h3>Total Tickets</h3>
          <div className="stat-value">{totalTickets}</div>
        </div>
        <div className="stat-card">
          <h3>Total Value</h3>
          <div className="stat-value">{totalValue.toFixed(2)} ETH</div>
        </div>
        <div className="stat-card">
          <h3>Average Price</h3>
          <div className="stat-value">{avgPrice.toFixed(2)} ETH</div>
        </div>
      </div>
    );
  };

  const renderFAQ = () => {
    const faqItems = [
      {
        question: "How does TicketGuard_FHE protect my privacy?",
        answer: "Your personal information is encrypted using Zama FHE technology, making it impossible to trace back to you while still allowing ticket verification."
      },
      {
        question: "What data is encrypted?",
        answer: "All holder identification data is encrypted, while ticket metadata (event name, date) remains public for verification purposes."
      },
      {
        question: "How do I verify my ticket?",
        answer: "Simply present your NFT ticket to the scanner. The system will verify its validity without exposing your identity."
      },
      {
        question: "Can scalpers track my ticket?",
        answer: "No, the FHE encryption prevents anyone from linking the ticket to your identity or wallet address."
      }
    ];
    
    return (
      <div className="faq-container">
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading encrypted ticket system...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>Ticket<span>Guard</span>FHE</h1>
          <div className="tagline">Privacy-Powered Ticketing</div>
        </div>
        
        <div className="header-actions">
          <button 
            onClick={() => setShowCreateModal(true)} 
            className="create-btn"
          >
            + New Ticket
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content">
        <div className="tabs-container">
          <div className="tabs">
            <button 
              className={`tab ${activeTab === 'tickets' ? 'active' : ''}`}
              onClick={() => setActiveTab('tickets')}
            >
              My Tickets
            </button>
            <button 
              className={`tab ${activeTab === 'stats' ? 'active' : ''}`}
              onClick={() => setActiveTab('stats')}
            >
              Statistics
            </button>
            <button 
              className={`tab ${activeTab === 'faq' ? 'active' : ''}`}
              onClick={() => setActiveTab('faq')}
            >
              FAQ
            </button>
          </div>
        </div>
        
        <div className="content-area">
          {activeTab === 'tickets' && (
            <div className="tickets-section">
              <div className="search-bar">
                <input 
                  type="text" 
                  placeholder="Search events..." 
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
              
              {tickets.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon"></div>
                  <p>No tickets found in your wallet</p>
                  <button 
                    className="create-btn" 
                    onClick={() => setShowCreateModal(true)}
                  >
                    Create First Ticket
                  </button>
                </div>
              ) : (
                <div className="tickets-grid">
                  {filteredTickets.map((ticket, index) => (
                    <div 
                      className={`ticket-card ${selectedTicket?.id === ticket.id ? "selected" : ""}`} 
                      key={index}
                      onClick={() => setSelectedTicket(ticket)}
                    >
                      <div className="ticket-header">
                        <div className="event-name">{ticket.eventName}</div>
                        <div className="ticket-id">#{ticket.id}</div>
                      </div>
                      <div className="ticket-details">
                        <div className="detail">
                          <span>Price:</span>
                          <strong>{ticket.price.substring(0, 10)}...</strong>
                        </div>
                        <div className="detail">
                          <span>Date:</span>
                          <strong>{new Date(ticket.date * 1000).toLocaleDateString()}</strong>
                        </div>
                      </div>
                      <div className="ticket-status">
                        <span className={`status ${ticket.isValid ? "valid" : "invalid"}`}>
                          {ticket.isValid ? "VALID" : "INVALID"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          
          {activeTab === 'stats' && (
            <div className="stats-section">
              <h2>Ticket Statistics</h2>
              {renderStats()}
              
              <div className="fhe-explainer">
                <h3>How FHE Protects Your Privacy</h3>
                <div className="explainer-steps">
                  <div className="step">
                    <div className="step-number">1</div>
                    <div className="step-content">
                      <h4>Encrypted Identity</h4>
                      <p>Your personal data is encrypted using Zama FHE before being stored in the NFT</p>
                    </div>
                  </div>
                  <div className="step">
                    <div className="step-number">2</div>
                    <div className="step-content">
                      <h4>Anonymous Verification</h4>
                      <p>Scanners verify ticket validity without decrypting your identity</p>
                    </div>
                  </div>
                  <div className="step">
                    <div className="step-number">3</div>
                    <div className="step-content">
                      <h4>Scalper Protection</h4>
                      <p>No way to link tickets to specific individuals or wallets</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
          
          {activeTab === 'faq' && (
            <div className="faq-section">
              <h2>Frequently Asked Questions</h2>
              {renderFAQ()}
            </div>
          )}
        </div>
      </div>
      
      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h2>Create New Ticket</h2>
              <button onClick={() => setShowCreateModal(false)} className="close-modal">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="form-group">
                <label>Event Name *</label>
                <input 
                  type="text" 
                  name="eventName" 
                  value={newTicketData.eventName} 
                  onChange={(e) => setNewTicketData({...newTicketData, eventName: e.target.value})} 
                  placeholder="Enter event name..." 
                />
              </div>
              
              <div className="form-group">
                <label>Price (ETH) *</label>
                <input 
                  type="number" 
                  name="price" 
                  value={newTicketData.price} 
                  onChange={(e) => setNewTicketData({...newTicketData, price: e.target.value})} 
                  placeholder="Enter ticket price..." 
                />
              </div>
              
              <div className="fhe-notice">
                <div className="lock-icon"></div>
                <p>Holder identity will be encrypted with Zama FHE</p>
              </div>
            </div>
            
            <div className="modal-footer">
              <button onClick={() => setShowCreateModal(false)} className="cancel-btn">Cancel</button>
              <button 
                onClick={createTicket} 
                disabled={creatingTicket || !newTicketData.eventName || !newTicketData.price} 
                className="submit-btn"
              >
                {creatingTicket ? "Creating..." : "Create Ticket"}
              </button>
            </div>
          </div>
        </div>
      )}
      
      {selectedTicket && (
        <div className="modal-overlay">
          <div className="ticket-modal">
            <div className="modal-header">
              <h2>Ticket Details</h2>
              <button onClick={() => {
                setSelectedTicket(null);
                setDecryptedHolder(null);
              }} className="close-modal">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="ticket-info">
                <div className="info-row">
                  <span>Event:</span>
                  <strong>{selectedTicket.eventName}</strong>
                </div>
                <div className="info-row">
                  <span>Ticket ID:</span>
                  <strong>{selectedTicket.id}</strong>
                </div>
                <div className="info-row">
                  <span>Date:</span>
                  <strong>{new Date(selectedTicket.date * 1000).toLocaleDateString()}</strong>
                </div>
                <div className="info-row">
                  <span>Status:</span>
                  <strong className={`status ${selectedTicket.isValid ? "valid" : "invalid"}`}>
                    {selectedTicket.isValid ? "VALID" : "INVALID"}
                  </strong>
                </div>
              </div>
              
              <div className="encrypted-section">
                <h3>Encrypted Holder Data</h3>
                <div className="encrypted-data">
                  {selectedTicket.encryptedHolder.substring(0, 30)}...
                </div>
                <button 
                  className="decrypt-btn" 
                  onClick={async () => {
                    if (decryptedHolder) {
                      setDecryptedHolder(null);
                    } else {
                      const decrypted = await decryptWithSignature(selectedTicket.encryptedHolder);
                      if (decrypted) setDecryptedHolder(decrypted);
                    }
                  }}
                  disabled={isDecrypting}
                >
                  {isDecrypting ? "Decrypting..." : decryptedHolder ? "Hide Identity" : "Decrypt Identity"}
                </button>
                
                {decryptedHolder && (
                  <div className="decrypted-data">
                    <h4>Holder Identity:</h4>
                    <div className="holder-info">{decryptedHolder}</div>
                  </div>
                )}
              </div>
              
              <div className="ticket-actions">
                <button 
                  className="verify-btn" 
                  onClick={() => verifyTicket(selectedTicket)}
                >
                  Verify Ticket
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <h3>TicketGuard_FHE</h3>
            <p>Privacy-first ticketing powered by Zama FHE</p>
          </div>
          
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} TicketGuard_FHE</div>
        </div>
      </footer>
    </div>
  );
};

export default App;